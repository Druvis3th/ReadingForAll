"""Build disposable mixed libraries for desktop/tests/library-benchmark.cjs."""
import base64
import hashlib
import io
import json
import os
import re
from statistics import median
from time import perf_counter
from pathlib import Path
import sqlite3
import sys
import tempfile
import zipfile
from contextlib import closing

SECTIONS = 24
LINES = 24
FORMATS = ("txt", "md", "html", "epub", "pdf")
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="


def epub(chapters):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml",
                   '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
        spine, items = [], []
        for i, body in enumerate(chapters):
            items.append(f'<item id="s{i}" href="s{i}.xhtml" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="s{i}"/>')
            z.writestr(f"s{i}.xhtml", f'<html xmlns="http://www.w3.org/1999/xhtml"><body>{body}</body></html>')
        z.writestr("book.opf", '<package version="2.0"><metadata><title>样本</title></metadata>'
                   f'<manifest>{"".join(items)}</manifest><spine>{"".join(spine)}</spine></package>')
    return buf.getvalue()


def pdf(book):
    # The Helvetica fixture has one line per Tj and no unextractable glyphs.
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", "",
               "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids, texts, pages = [], [], []
    for n in range(1, SECTIONS + 1):
        lines = [f"FieldLog Sample+7 {book:03}-{n:02}"] + [
            f"Observation {i:02} from a quiet lake. The wind was light by noon."
            for i in range(1, LINES)
        ]
        stream = "BT /F1 11 Tf 30 594 Td 22 TL " + " T* ".join(f"({s}) Tj" for s in lines) + " ET"
        texts.append(" ".join(lines))
        pages.append(dict(title=f"第 {n} 页", label=str(n), width=480, height=640, rotation=0, text=True))
        kids.append(f"{len(objects)+1} 0 R")
        objects.append("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 640] "
                       "/Resources << /Font << /F1 3 0 R >> >> "
                       f"/Contents {len(objects)+2} 0 R >>")
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    objects[1] = f'<< /Type /Pages /Count {len(pages)} /Kids [{" ".join(kids)}] >>'
    data, offsets = "%PDF-1.7\n", []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{i} 0 obj\n{obj}\nendobj\n"
    start = len(data)
    data += f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n"
    data += "".join(f"{x:010} 00000 n \n" for x in offsets)
    data += f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"
    raw = data.encode("ascii")
    info = dict(version=1, textVersion=2, size=len(raw), digest=hashlib.sha256(raw).hexdigest(),
                pages=pages, toc=[], readable=len(pages))
    return raw, info, texts


def add_book(r, n, kind):
    name = f"样本 {n:03} {kind.upper()}"
    if kind == "pdf":
        raw, info, texts = pdf(n)
        token = r.api({"op":"pdf_begin"})["token"]
        r.api(dict(op="pdf_append", token=token, seq=0, data=base64.b64encode(raw).decode()))
        return r.api(dict(op="pdf_import", token=token, pdf=info, texts=texts, cover=PNG, meta={"name":name}))["id"]
    chapters = []
    for idx in range(1, SECTIONS+1):
        heading = f"第{idx}章 观察记录"
        lines = [f"星湾手札 FieldLog Sample+7 {n:03}-{idx:02}"] + [
            f"第{i:02}次观察。这一带的水面有许多芦苇，叶片间有很轻的风，沿岸的小径经过一座木桥，远处能看见几棵柳树。"
            for i in range(1, LINES)
        ]
        if kind in ("txt", "md"):
            chapters.append(("# " if kind == "md" else "") + heading + "\n\n" + "\n\n".join(lines))
        else:
            chapters.append(f"<h1>{heading}</h1>" + "".join(f"<p>{s}</p>" for s in lines))
    raw = epub(chapters) if kind == "epub" else "\n\n".join(chapters).encode("utf-8")
    files = [{"path":f"{n}.{kind}", "data":base64.b64encode(raw).decode()}]
    return r.api(dict(op="import", name=name, files=files, confirmEpubWarnings=True))["id"]


def compare_index(file):
    """Optional read-only experiment on the imported chapters, excluding UI and built-ins."""
    with closing(sqlite3.connect(":memory:", uri=True)) as db:
        db.execute("attach database ? as sample", (file.resolve().as_uri()+"?mode=ro",))
        start = perf_counter()
        db.execute("create virtual table candidate using fts5(plain, content='', tokenize='trigram')")
        db.execute("insert into candidate(rowid,plain) select rowid,plain from sample.chapters")
        db.commit()
        elapsed = round(1000 * (perf_counter()-start))
        used = db.execute("pragma main.page_count").fetchone()[0] * db.execute("pragma main.page_size").fetchone()[0]
        print("FTS_BUILD", json.dumps(dict(ms=elapsed, bytes=used)), flush=True)
        active = {row[0] for row in db.execute("select id,meta from sample.books") if not json.loads(row[1]).get("archived")}
        for term in ("星湾手札", "fIeLdLoG", "Sample+7", "Sample+7 001-04", "星湾不存在的词"):
            regex = re.compile(re.escape(term), re.I)
            def query(indexed):
                sql = "select c.rowid,c.book,c.plain from sample.chapters c"
                args = ()
                if indexed:
                    sql += " where c.rowid in (select rowid from candidate where candidate match ?)"
                    args = ('"' + term.replace('"','""') + '"',)
                return [(key, m.start()) for key, book, text in db.execute(sql+" order by c.rowid", args)
                        if book in active for m in regex.finditer(text)]
            times = [[], []]
            for i in range(20):
                results = [None, None]
                for indexed in (i % 2, 1 - i % 2):
                    start = perf_counter()
                    results[indexed] = query(indexed)
                    times[indexed].append(1000 * (perf_counter()-start))
                if results[0] != results[1]:
                    raise ValueError("Candidate query missed an occurrence")
            print("FTS_RESULT", json.dumps(dict(term=term, hits=len(results[0]),
                  scan=round(median(times[0]),1), trigram=round(median(times[1]),1))), flush=True)


def main(directory, sizes):
    root = Path(directory).resolve()
    if root.parent != Path(tempfile.gettempdir()).resolve() or not root.name.startswith("rfa-library-bench-") or any(root.iterdir()):
        raise ValueError("Expected a fresh benchmark folder")
    os.environ["ISM_HOME"] = str(root)
    import server as r
    r.write_schedule({"backup":False, "enabled":False})
    r.init()
    keys = []
    for n in range(1, max(sizes)-4):
        key = add_book(r, n, FORMATS[(n-1) % len(FORMATS)])
        keys.append(key)
        if n % 20 == 0:
            r.api(dict(op="archive", id=key, archive=True))
        count = n + 5
        if count in sizes:
            file = root / f"sample-{count}.db"
            r._copy_database(r.DB, file)
            r.verify(file)
            with closing(sqlite3.connect(file)) as db:
                chapters, chars = db.execute("select count(*),sum(length(plain)) from chapters").fetchone()
            queries = [{"q":q} for q in ("星湾手札","fIeLdLoG","Sample+7","星湾不存在的词")]
            queries.extend([{"q":"Sample+7","offset":53},{"q":"FieldLog","books":[keys[1],keys[4]]}])
            queries.append({"q":"FieldLog","bookId":keys[4]})
            with closing(sqlite3.connect(file)) as db:
                ids = [row[0] for row in db.execute("select id from chapters where book=? order by ord limit 3", (keys[0],))]
            queries.append({"q":"星湾手札","ids":ids})
            cases = [dict(request=q, expected=r.api(dict(q, op="search"))) for q in queries]
            sample = dict(count=count, booksOnShelf=count-n//20, chapters=chapters, chars=chars,
                          databaseBytes=file.stat().st_size,cases=cases)
            file.with_suffix(".json").write_text(json.dumps(sample,ensure_ascii=False),encoding="utf-8")
            print(count, chapters, chars, file.stat().st_size, [c["expected"]["total"] for c in cases], flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--compare-index"]:
        compare_index(Path(sys.argv[2]))
    else:
        main(sys.argv[1], [int(n) for n in sys.argv[2:]])
