"""Local PDF uploads. Only the final commit writes to the library."""
import base64
import hashlib
import html
import json
import math
import time
import uuid

import imports

CHUNK = 1024 * 1024
LIMIT = 64 * CHUNK
# Serialized by server.write_lock. A new upload invalidates any abandoned one.
_upload = None


def _number(x):
    return type(x) in (float, int) and -1e12 < x < 1e12 and math.isfinite(x)


def validate_index(info):
    if (not isinstance(info, dict) or info.get("version") != 1 or info.get("textVersion", 1) not in (1, 2)
            or type(info.get("size")) is not int or not 8 <= info["size"] <= LIMIT
            or not isinstance(info.get("pages"), list) or not 1 <= len(info["pages"]) <= 4000
            or not isinstance(info.get("toc"), list) or len(info["toc"]) > 4000):
        raise ValueError("PDF 大小、版本或页索引无效")
    for page in info["pages"]:
        if not isinstance(page, dict):
            raise ValueError("PDF 页面无效")
        w, h = page.get("width"), page.get("height")
        if (not _number(w) or not _number(h) or not 0 < min(w, h) <= max(w, h) <= 32000
                or max(w, h) / min(w, h) > 30 or page.get("rotation") not in (0, 90, 180, 270)
                or not isinstance(page.get("text"), bool)
                or not isinstance(page.get("label"), str) or len(page["label"]) > 40
                or not isinstance(page.get("title"), str) or not 1 <= len(page["title"]) <= 180):
            raise ValueError("PDF 页面尺寸、方向或页码无效")
    if info.get("readable") != sum(p["text"] for p in info["pages"]):
        raise ValueError("PDF 文字页数不符")
    for entry in info["toc"]:
        if (not isinstance(entry, dict) or type(entry.get("index")) is not int
                or not 0 <= entry["index"] < len(info["pages"])
                or not isinstance(entry.get("title"), str) or len(entry["title"]) > 180
                or type(entry.get("depth")) is not int or not 0 <= entry["depth"] <= 12
                or entry.get("top") is not None and not _number(entry["top"])):
            raise ValueError("PDF 书签无效")


def _validate_view(view):
    if (not isinstance(view, dict) or len(json.dumps(view, ensure_ascii=False).encode()) > 512
            or view.get("mode", "width") not in ("width", "fit", "custom")
            or type(view.get("flow", False)) is not bool
            or type(view.get("turn", 0)) is not int or view.get("turn", 0) not in (0, 90, 180, 270)
            or not _number(view.get("scale", 1)) or not .15 <= view.get("scale", 1) <= 5
            or not _number(view.get("left", 0)) or not 0 <= view.get("left", 0) <= 1):
        raise ValueError("PDF 视图参数无效")


def _verify_positions(db):
    columns = {row[1] for row in db.execute("pragma table_info(pdf_positions)")}
    if not columns:
        return
    view = "p.view" if "view" in columns else "'{}'"
    rows = db.execute(f"select p.fraction,{view},c.id,b.stamp from pdf_positions p "
                      "left join chapters c on c.id=p.chapter and c.book=p.book "
                      "left join books b on b.id=p.book")
    for fraction, raw, chapter, signature in rows:
        if (not chapter or not str(signature).startswith("pdf:") or
                not _number(fraction) or not 0 <= fraction <= 1):
            raise ValueError("PDF 续读位置无效")
        try:
            _validate_view(json.loads(raw))
        except (TypeError, ValueError) as e:
            raise ValueError("PDF 视图参数无效") from e


def verify(db):
    # Pre-PDF libraries may have neither a stamp column nor a chunk table.
    stamp = "stamp" if db.execute("select 1 from pragma_table_info('books') where name='stamp'").fetchone() else "null"
    tables = {name for name, in db.execute("select name from sqlite_master where type='table'")}
    if "pdf_positions" in tables:
        _verify_positions(db)
    if "pdf_chunks" in tables and db.execute(
        "select 1 from pdf_chunks p left join books b on b.id=p.book "
        "where b.id is null or coalesce(b.stamp,'') not like 'pdf:%' limit 1"
    ).fetchone():
        raise ValueError("PDF 分块缺少对应书籍")
    for key, raw, signature in db.execute(f"select id,meta,{stamp} from books"):
        meta = json.loads(raw)
        if "pdf" not in meta and not str(signature).startswith("pdf:"):
            continue
        info = meta.get("pdf")
        validate_index(info)
        if "pdf_chunks" not in tables:
            raise ValueError("PDF 数据分块缺失")
        digest = hashlib.sha256()
        size = 0
        for n, (seq, data) in enumerate(db.execute(
            "select seq,data from pdf_chunks where book=? order by seq", (key,)
        )):
            if (seq != n or not isinstance(data, bytes) or not data
                    or len(data) != min(CHUNK, info["size"] - size)):
                raise ValueError("PDF 数据分块缺失")
            size += len(data)
            digest.update(data)
        if size != info["size"] or digest.hexdigest() != info.get("digest") or signature != "pdf:" + digest.hexdigest():
            raise ValueError("PDF 数据不完整，无法恢复")
        rows = db.execute("select ord,title,source,plain,body,checksum from chapters where book=? order by ord", (key,))
        for i, page in enumerate(info["pages"]):
            row = rows.fetchone()
            if not row or row[:3] != (i, page["title"], "page:" + str(i+1)):
                raise ValueError("PDF 页索引不完整")
            text, body, signature = row[3:]
            if (not isinstance(text, str) or bool(text.strip()) != page["text"]
                    or body not in ("<p>" + html.escape(text, quote=q) + "</p>" for q in (False, True))
                    or hashlib.sha256(body.encode()).hexdigest() != signature):
                raise ValueError("PDF 文字索引与页面不符")
        if rows.fetchone():
            raise ValueError("PDF 页数不符")


def handle(db, a, add, backup):
    global _upload
    op = a["op"]
    if op == "pdf_resume":
        if not db.execute("select 1 from sqlite_master where type='table' and name='pdf_positions'").fetchone():
            return {}
        row = db.execute("select * from pdf_positions where book=?", (a["id"],)).fetchone()
        if not row:
            return {}
        return {"chapter": row[1], "fraction": row[2], "view": json.loads(row[3]) if len(row) > 3 else {}}
    if op == "pdf_position":
        fraction = a.get("fraction")
        if type(fraction) not in (int, float) or not 0 <= fraction <= 1:
            raise ValueError("PDF 页内位置无效")
        db.execute("begin immediate")
        if not db.execute("select 1 from chapters c join books b on b.id=c.book "
                          "where c.book=? and c.id=? and b.stamp like 'pdf:%'",
                          (a["id"], a["chapter"])).fetchone():
            raise ValueError("PDF 页面已不存在")
        _validate_view(a.get("view", {}))
        view = json.dumps(a.get("view", {}), allow_nan=False)
        db.execute("create table if not exists pdf_positions(book text primary key,chapter text not null,"
                   "fraction real not null,view text not null default '{}')")
        if not db.execute("select 1 from pragma_table_info('pdf_positions') where name='view'").fetchone():
            db.execute("alter table pdf_positions add column view text not null default '{}'")
        db.execute("insert or replace into pdf_positions values(?,?,?,?)", (a["id"], a["chapter"], fraction, view))
        return {}
    if op == "pdf_chunk":
        row = db.execute("select data from pdf_chunks where book=? and seq=?",
                         (a["id"], a["seq"])).fetchone()
        if not row:
            raise ValueError("PDF 分块缺失，请恢复备份")
        return row[0]
    if op == "pdf_begin":
        _upload = (uuid.uuid4().hex, bytearray())
        return {"token": _upload[0]}
    if not _upload or _upload[0] != a.get("token"):
        raise ValueError("上传已失效，请重新导入")
    buf = _upload[1]
    if op == "pdf_append":
        data = base64.b64decode(a["data"], validate=True)
        if (not 0 < len(data) <= CHUNK or type(a.get("seq")) is not int
                or a["seq"] * CHUNK != len(buf) or len(buf)+len(data) > LIMIT):
            raise ValueError("PDF 分块顺序或大小错误")
        buf.extend(data)
        return {}
    _upload = None
    if op == "pdf_cancel":
        return {}
    if op != "pdf_import":
        raise ValueError("无效 PDF 操作")
    info, texts = a["pdf"], a["texts"]
    validate_index(info)
    digest = hashlib.sha256(buf).hexdigest()
    if (not buf.startswith(b"%PDF-") or b"%%EOF" not in buf[-65536:] or
            digest != info.get("digest") or len(buf) != info.get("size") or
            not isinstance(texts, list) or len(texts) != len(info["pages"]) or
            not all(isinstance(t, str) and bool(t.strip()) == page["text"] for t, page in zip(texts, info["pages"])) or
            sum(len(t.encode("utf-16-le")) for t in texts) > 24000000):
        raise ValueError("PDF 文件或页索引无效")
    stamp = "pdf:" + digest
    db.execute("begin immediate")
    if db.execute("select 1 from books where stamp=?", (stamp,)).fetchone():
        raise ValueError("该 PDF 已导入，请检查书架和已归档图书")
    if not db.execute("select 1 from sqlite_master where name='pdf_chunks'").fetchone():
        backup("before-pdf-" + str(time.time_ns()))
    db.execute("create table if not exists pdf_chunks(book text,seq integer,data blob not null,primary key(book,seq))")
    key = "b" + imports.uid()
    meta = imports.fields(a["meta"])
    if not meta.get("name"):
        raise ValueError("请填写书名")
    meta.update(format="PDF", pdf=info)
    cover = imports.raster(base64.b64decode(a["cover"].split(",")[-1], validate=True))
    if not cover:
        raise ValueError("PDF 封面无效或超过 3 MiB")
    db.execute("insert into books(id,meta,cover,stamp,source,etag,selection) values(?,?,?,?,'','','[]')",
               (key, json.dumps(meta), cover, stamp))
    add(db, dict(kind="layer", scope=key, title="第一遍阅读", order=0, visible=True, opacity=80))
    for offset in range(0, len(buf), CHUNK):
        db.execute("insert into pdf_chunks values(?,?,?)",
                   (key, offset//CHUNK, memoryview(buf)[offset:offset+CHUNK]))
    for i, (page, text) in enumerate(zip(info["pages"], texts)):
        body = "<p>" + html.escape(text) + "</p>"
        db.execute("insert into chapters(id,book,ord,title,source,checksum,body,plain) values(?,?,?,?,?,?,?,?)",
                   (key+"_"+imports.uid(), key, i, page["title"], "page:"+str(i+1),
                    hashlib.sha256(body.encode()).hexdigest(), body, text))
    return {"id": key}
