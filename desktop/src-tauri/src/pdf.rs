use crate::{
    store::{self, Result},
    sync::field,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::path::Path;

const CHUNK: usize = 1 << 20;

fn validate_index(info: &V) -> Result<()> {
    let pages = info["pages"].as_array().ok_or("缺少 PDF 页索引")?;
    let toc = info["toc"].as_array().ok_or("缺少 PDF 书签")?;
    let size = info["size"].as_u64().unwrap_or(0);
    if info["version"] != 1
        || !matches!(
            info.get("textVersion").unwrap_or(&json!(1)).as_u64(),
            Some(1 | 2)
        )
        || !(8..=64 * CHUNK as u64).contains(&size)
        || !(1..=4000).contains(&pages.len())
        || toc.len() > 4000
    {
        return Err("PDF 大小、版本或页索引无效".into());
    }
    let mut readable = 0;
    for page in pages {
        let w = page["width"].as_f64().unwrap_or(0.0);
        let h = page["height"].as_f64().unwrap_or(0.0);
        if w.min(h) <= 0.0
            || w.max(h) > 32000.0
            || w.max(h) / w.min(h) > 30.0
            || !matches!(page["rotation"].as_u64(), Some(0 | 90 | 180 | 270))
            || !page["text"].is_boolean()
            || !page["label"].is_string()
            || field(page, "label").chars().count() > 40
            || !(1..=180).contains(&field(page, "title").chars().count())
        {
            return Err("PDF 页面尺寸、方向或页码无效".into());
        }
        if page["text"] == true {
            readable += 1;
        }
    }
    if info["readable"] != readable {
        return Err("PDF 文字页数不符".into());
    }
    for item in toc {
        if item["index"].as_u64().unwrap_or(u64::MAX) >= pages.len() as u64
            || !item["title"].is_string()
            || field(item, "title").chars().count() > 180
            || item["depth"].as_u64().unwrap_or(u64::MAX) > 12
            || (!item["top"].is_null() && !item["top"].as_f64().is_some_and(|v| v.abs() < 1e12))
        {
            return Err("PDF 书签无效".into());
        }
    }
    Ok(())
}

fn cover(req: &V) -> Result<String> {
    let data = field(req, "cover").split(',').next_back().unwrap_or("");
    if data.len() > 4 * 1024 * 1024 {
        return Err("PDF 封面超过 3 MiB".into());
    }
    let bytes = STANDARD.decode(data)?;
    let kind = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "gif"
    } else if bytes.starts_with(b"RIFF") {
        "webp"
    } else {
        return Err("PDF 封面无效".into());
    };
    Ok(format!("data:image/{kind};base64,{data}"))
}

pub fn chunk(path: &Path, book: &str, seq: u32) -> Result<Vec<u8>> {
    let db = store::readonly(path)?;
    let data: Vec<u8> = db
        .query_row(
            "select data from pdf_chunks where book=? and seq=?",
            params![book, seq],
            |row| row.get(0),
        )
        .optional()?
        .ok_or("PDF 分块缺失，请恢复备份")?;
    Ok(data)
}

#[derive(Default)]
pub struct Upload {
    token: String,
    bytes: Vec<u8>,
}

impl Upload {
    pub fn request(&mut self, req: &V, path: &Path, backups: &Path) -> Result<V> {
        let op = field(req, "op");
        if op == "pdf_resume" {
            let db = store::readonly(path)?;
            if !db.query_row("select exists(select 1 from sqlite_master where type='table' and name='pdf_positions')",
                             [], |r| r.get::<_,bool>(0))? {
                return Ok(json!({}));
            }
            let row = db
                .query_row(
                    "select * from pdf_positions where book=?",
                    [field(req, "id")],
                    |r| {
                        Ok((
                            r.get::<_, String>(1)?,
                            r.get::<_, f64>(2)?,
                            r.get::<_, String>(3).unwrap_or_else(|_| "{}".to_string()),
                        ))
                    },
                )
                .optional()?;
            return Ok(match row {
                Some((chapter, fraction, settings)) => {
                    let view: V = serde_json::from_str(&settings)?;
                    json!({"chapter":chapter,"fraction":fraction,"view":view})
                }
                None => json!({}),
            });
        }
        if op == "pdf_position" {
            let fraction = req["fraction"]
                .as_f64()
                .filter(|n| (0.0..=1.0).contains(n))
                .ok_or("PDF 页内位置无效")?;
            let mut db = Connection::open(path)?;
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let book = field(req, "id");
            let chapter = field(req, "chapter");
            if !tx.query_row(
                "select exists(select 1 from chapters c join books b on b.id=c.book
                             where c.book=? and c.id=? and b.stamp like 'pdf:%')",
                [book, chapter],
                |r| r.get::<_, bool>(0),
            )? {
                return Err("PDF 页面已不存在".into());
            }
            let view = req.get("view").cloned().unwrap_or_else(|| json!({}));
            validate_view(&view)?;
            let view = view.to_string();
            tx.execute_batch("create table if not exists pdf_positions(book text primary key,chapter text not null,
                             fraction real not null,view text not null default '{}')")?;
            if !tx.query_row(
                "select exists(select 1 from pragma_table_info('pdf_positions') where name='view')",
                [],
                |r| r.get::<_, bool>(0),
            )? {
                tx.execute_batch(
                    "alter table pdf_positions add column view text not null default '{}'",
                )?;
            }
            tx.execute(
                "insert or replace into pdf_positions values(?,?,?,?)",
                params![book, chapter, fraction, view],
            )?;
            tx.commit()?;
            return Ok(json!({}));
        }
        if op == "pdf_begin" {
            self.token = store::key();
            self.bytes.clear();
            return Ok(json!({"token": self.token}));
        }
        if self.token.is_empty() || field(req, "token") != self.token {
            return Err("上传已失效，请重新导入".into());
        }
        if op == "pdf_append" {
            let data = STANDARD.decode(field(req, "data"))?;
            if data.is_empty()
                || data.len() > CHUNK
                || self.bytes.len() + data.len() > 64 * CHUNK
                || req["seq"]
                    .as_u64()
                    .and_then(|n| n.checked_mul(CHUNK as u64))
                    != Some(self.bytes.len() as u64)
            {
                return Err("PDF 分块顺序或大小错误".into());
            }
            self.bytes.extend(data);
            return Ok(json!({}));
        }
        let buf = std::mem::take(self).bytes;
        if op == "pdf_cancel" {
            return Ok(json!({}));
        }
        let info = &req["pdf"];
        validate_index(info)?;
        let image = cover(req)?;
        let pages = info["pages"].as_array().ok_or("缺少 PDF 页索引")?;
        let texts = req["texts"].as_array().ok_or("缺少 PDF 正文")?;
        let digest = format!("{:x}", Sha256::digest(&buf));
        if op != "pdf_import"
            || !buf.starts_with(b"%PDF-")
            || !buf[buf.len().saturating_sub(65536)..]
                .windows(5)
                .any(|w| w == b"%%EOF")
            || info["digest"] != digest
            || info["size"] != buf.len()
            || !(1..=4000).contains(&pages.len())
            || pages.len() != texts.len()
        {
            return Err("PDF 文件或页索引无效".into());
        }
        let mut chars = 0;
        for (page, value) in pages.iter().zip(texts) {
            let text = value.as_str().ok_or("PDF 页文本无效")?;
            chars += text.encode_utf16().count();
            if chars > 12000000 || page["text"] != (!text.trim().is_empty()) {
                return Err("PDF 文字层无效或过大".into());
            }
        }
        let mut meta = json!({"format":"PDF","pdf":info});
        for k in [
            "name",
            "author",
            "series",
            "order",
            "category",
            "publisher",
            "tags",
            "status",
        ] {
            meta[k] = json!(field(&req["meta"], k)
                .trim()
                .chars()
                .take(180)
                .collect::<String>());
        }
        if field(&meta, "name").is_empty() {
            return Err("请填写书名".into());
        }
        let mut db = Connection::open(path)?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let stamp = format!("pdf:{digest}");
        if tx.query_row(
            "select exists(select 1 from books where stamp=?)",
            [&stamp],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("该 PDF 已导入，请检查书架和已归档图书".into());
        }
        if !tx.query_row(
            "select exists(select 1 from sqlite_master where name='pdf_chunks')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            std::fs::create_dir_all(backups)?;
            store::snapshot(
                path,
                &backups.join(format!("before-pdf-{}.db", store::now())),
            )?;
        }
        tx.execute_batch("create table if not exists pdf_chunks(book text,seq integer,data blob not null,primary key(book,seq))")?;
        let id = format!("b{}", store::key());
        tx.execute("insert into books(id,meta,cover,stamp,source,etag,selection) values(?,?,?,?,'','','[]')",
                   params![id,meta.to_string(),image,stamp])?;
        let mut docs = store::latest(&tx)?;
        store::add(
            &tx,
            &mut docs,
            json!({"kind":"layer","scope":id,"title":"第一遍阅读","order":0,"visible":true,"opacity":80}),
        )?;
        for (i, chunk) in buf.chunks(CHUNK).enumerate() {
            tx.execute(
                "insert into pdf_chunks values(?,?,?)",
                params![id, i, chunk],
            )?;
        }
        for (i, page) in pages.iter().enumerate() {
            let text = texts[i].as_str().ok_or("PDF 页文本无效")?;
            let body = format!(
                "<p>{}</p>",
                text.replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            );
            tx.execute("insert into chapters(id,book,ord,title,source,checksum,body,plain) values(?,?,?,?,?,?,?,?)",
                       params![format!("{}_{}",id,store::key()),id,i,field(page,"title"),format!("page:{}",i+1),
                               crate::sync::hash(&body),body,text])?;
        }
        tx.commit()?;
        Ok(json!({"id":id}))
    }
}

fn validate_view(view: &V) -> Result<()> {
    if !view.is_object()
        || view.to_string().len() > 512
        || view
            .get("mode")
            .is_some_and(|v| !matches!(v.as_str(), Some("fit" | "width" | "custom")))
        || view.get("flow").is_some_and(|v| !v.is_boolean())
        || view
            .get("turn")
            .is_some_and(|v| !matches!(v.as_u64(), Some(0 | 90 | 180 | 270)))
        || view
            .get("scale")
            .is_some_and(|v| !v.as_f64().is_some_and(|n| (0.15..=5.0).contains(&n)))
        || view
            .get("left")
            .is_some_and(|v| !v.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)))
    {
        return Err("PDF 视图参数无效".into());
    }
    Ok(())
}

fn verify_positions(db: &Connection) -> Result<()> {
    let has_view: bool = db.query_row(
        "select exists(select 1 from pragma_table_info('pdf_positions') where name='view')",
        [],
        |r| r.get(0),
    )?;
    let view = if has_view { "p.view" } else { "'{}'" };
    let mut stmt = db.prepare(&format!(
        "select p.fraction,{view},c.id,b.stamp from pdf_positions p
        left join chapters c on c.id=p.chapter and c.book=p.book left join books b on b.id=p.book"
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if !(0.0..=1.0).contains(&row.get::<_, f64>(0)?)
            || row.get::<_, Option<String>>(2)?.is_none()
            || !row
                .get::<_, Option<String>>(3)?
                .is_some_and(|s| s.starts_with("pdf:"))
        {
            return Err("PDF 续读位置无效".into());
        }
        let data: String = row.get(1)?;
        validate_view(&serde_json::from_str(&data).map_err(|_| "PDF 视图参数无效")?)?;
    }
    Ok(())
}

pub fn verify(db: &Connection) -> Result<()> {
    let has_table = |name: &str| {
        db.query_row(
            "select exists(select 1 from sqlite_master where type='table' and name=?)",
            [name],
            |r| r.get::<_, bool>(0),
        )
    };
    if has_table("pdf_positions")? {
        verify_positions(db)?;
    }
    let has_chunks = has_table("pdf_chunks")?;
    if has_chunks
        && db.query_row(
            "select exists(select 1 from pdf_chunks p left join books b on b.id=p.book
        where b.id is null or coalesce(b.stamp,'') not like 'pdf:%')",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err("PDF 分块缺少对应书籍".into());
    }
    let has_stamp = db.query_row(
        "select exists(select 1 from pragma_table_info('books') where name='stamp')",
        [],
        |r| r.get::<_, bool>(0),
    )?;
    let mut books = db.prepare(if has_stamp {
        "select id,meta,stamp from books"
    } else {
        "select id,meta,null from books"
    })?;
    let mut rows = books.query([])?;
    while let Some(row) = rows.next()? {
        let meta: V = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let signature = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        if meta.get("pdf").is_none() && !signature.starts_with("pdf:") {
            continue;
        }
        let info = &meta["pdf"];
        validate_index(info)?;
        if !has_chunks {
            return Err("PDF 数据分块缺失".into());
        }
        let id: String = row.get(0)?;
        let mut chunks = db.prepare("select seq,data from pdf_chunks where book=? order by seq")?;
        let mut parts = chunks.query([&id])?;
        let expected = info["size"].as_u64().ok_or("PDF 大小无效")? as usize;
        let mut size = 0;
        let mut digest = Sha256::new();
        while let Some(part) = parts.next()? {
            let data = part.get_ref(1)?.as_blob()?;
            if part.get::<_, usize>(0)? != size / CHUNK
                || data.len() != CHUNK.min(expected.saturating_sub(size))
                || data.is_empty()
            {
                return Err("PDF 数据分块缺失".into());
            }
            digest.update(data);
            size += data.len();
        }
        let hash = format!("{:x}", digest.finalize());
        if size != expected || info["digest"] != hash || signature != format!("pdf:{hash}") {
            return Err("PDF 数据不完整，无法恢复".into());
        }
        let mut stmt = db.prepare(
            "select ord,title,source,plain,body,checksum from chapters where book=? order by ord",
        )?;
        let mut rows = stmt.query([&id])?;
        for (i, page) in info["pages"]
            .as_array()
            .ok_or("缺少页索引")?
            .iter()
            .enumerate()
        {
            let row = rows.next()?.ok_or("PDF 页索引不完整")?;
            if row.get::<_, usize>(0)? != i
                || row.get::<_, String>(1)? != field(page, "title")
                || row.get::<_, String>(2)? != format!("page:{}", i + 1)
            {
                return Err("PDF 页索引不完整".into());
            }
            let text: String = row.get(3)?;
            let body: String = row.get(4)?;
            let expected = format!(
                "<p>{}</p>",
                text.replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            );
            // The Python writer additionally escapes quotation marks.
            if page["text"] != !text.trim().is_empty()
                || (body != expected
                    && body != expected.replace('"', "&quot;").replace('\'', "&#x27;"))
                || crate::sync::hash(&body) != row.get::<_, String>(5)?
            {
                return Err("PDF 文字索引与页面不符".into());
            }
        }
        if rows.next()?.is_some() {
            return Err("PDF 页数不符".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Result<Self> {
            let dir = std::env::temp_dir().join(format!("rfa-pdf-{}", store::key()));
            fs::create_dir(&dir)?;
            let fixture = Self(dir);
            store::initialize(&fixture.0, &fixture.0.join("profile"))?;
            Ok(fixture)
        }
        fn db(&self) -> PathBuf {
            self.0.join("profile/data/ismism.db")
        }
        fn request(&self, upload: &mut Upload, req: V) -> Result<V> {
            upload.request(&req, &self.db(), &self.0.join("backups"))
        }
        fn stage(&self, upload: &mut Upload) -> Result<V> {
            let token = self.request(upload, json!({"op":"pdf_begin"}))?["token"].clone();
            // Tests here exercise the storage boundary. The browser tests supply real PDF streams.
            let mut bytes = b"%PDF-1.7\n".to_vec();
            bytes.resize(CHUNK, b' ');
            bytes.extend(b"%%EOF\n");
            for (seq, chunk) in bytes.chunks(CHUNK).enumerate() {
                self.request(upload,json!({"op":"pdf_append","token":token,"seq":seq,"data":STANDARD.encode(chunk)}))?;
            }
            Ok(json!({
                "op":"pdf_import","token":token,"cover":"data:image/jpeg;base64,/9j/",
                "meta":{"name":"分页测试"},"texts":["test 文本"],
                "pdf":{"version":1,"textVersion":2,"size":bytes.len(),"readable":1,"toc":[],
                       "digest":format!("{:x}",Sha256::digest(&bytes)),
                       "pages":[{"title":"第 i 页","label":"i","width":480,"height":640,"rotation":0,"text":true}]}
            }))
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn upload_cancel_and_invalid_indexes_leave_library_intact() -> Result<()> {
        let f = Fixture::new()?;
        let mut upload = Upload::default();
        let req = f.stage(&mut upload)?;
        f.request(&mut upload, json!({"op":"pdf_cancel","token":req["token"]}))?;
        assert!(upload.bytes.is_empty());
        assert!(f.request(&mut upload, req).is_err());
        let mut req = f.stage(&mut upload)?;
        req["pdf"]["pages"][0]["rotation"] = json!(45);
        assert!(f.request(&mut upload, req).is_err());
        let mut req = f.stage(&mut upload)?;
        req["pdf"]["toc"] = json!([{"title":"越界","index":1,"depth":0}]);
        assert!(f.request(&mut upload, req).is_err());
        let mut req = f.stage(&mut upload)?;
        req["pdf"]["digest"] = json!("changed");
        assert!(f.request(&mut upload, req).is_err());
        let req = f.stage(&mut upload)?;
        let bad = f.0.join("not-a-directory");
        fs::write(&bad, b"not a directory")?;
        assert!(upload.request(&req, &f.db(), &bad).is_err());
        let db = store::readonly(&f.db())?;
        assert_eq!(
            db.query_row("select count(*) from books", [], |r| r.get::<_, usize>(0))?,
            0
        );
        assert_eq!(
            db.query_row("select count(*) from chapters", [], |r| r
                .get::<_, usize>(0))?,
            0
        );
        assert_eq!(store::latest(&db)?.len(), 1);
        Ok(())
    }

    #[test]
    fn position_chunks_and_index_checked_before_restore() -> Result<()> {
        let f = Fixture::new()?;
        let mut upload = Upload::default();
        let req = f.stage(&mut upload)?;
        let id = f.request(&mut upload, req)?["id"].clone();
        let req = f.stage(&mut upload)?;
        assert!(f.request(&mut upload, req).is_err());
        let db = Connection::open(f.db())?;
        store::verify(&db)?;
        let cid: String = db.query_row("select id from chapters", [], |r| r.get(0))?;
        let read = json!({"op":"pdf_resume","id":id});
        assert_eq!(f.request(&mut upload, read.clone())?, json!({}));
        let mut write =
            json!({"op":"pdf_position","id":id,"chapter":cid,"fraction":0.31,"view":{"turn":90}});
        f.request(&mut upload, write.clone())?;
        for value in [json!(true), json!(-1), json!(1.1), V::Null] {
            write["fraction"] = value;
            assert!(f.request(&mut upload, write.clone()).is_err());
        }
        write["fraction"] = json!(0.5);
        for value in [
            json!([]),
            json!({"turn":45}),
            json!({"left":2}),
            json!({"scale":0}),
            json!({"mode":"other"}),
            json!({"flow":1}),
        ] {
            write["view"] = value;
            assert!(f.request(&mut upload, write.clone()).is_err());
        }
        write["view"] = json!({});
        write["chapter"] = json!("unknown");
        assert!(f.request(&mut upload, write).is_err());
        assert_eq!(
            f.request(&mut upload, read)?,
            json!({"chapter":cid,"fraction":0.31,"view":{"turn":90}})
        );
        for sql in [
            "delete from pdf_chunks where seq=0",
            "update pdf_chunks set data=zeroblob(length(data)) where seq=0",
            "update chapters set ord=12",
            "update chapters set plain='changed'",
            "update pdf_positions set chapter='missing'",
            "update pdf_positions set view='[]'",
            "update pdf_positions set fraction=-1",
            "drop table pdf_chunks",
        ] {
            db.execute_batch("savepoint damage")?;
            db.execute(sql, [])?;
            assert!(store::verify(&db).is_err());
            db.execute_batch("rollback to damage; release damage")?;
            store::verify(&db)?;
        }
        Ok(())
    }
}
