"""Local book ingestion. Imported markup is rebuilt with a small, passive tag set."""

import subprocess, tempfile, shutil, os
import base64, hashlib, html, io, json, posixpath, re, sys, uuid, zipfile, time
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import unquote
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.error import URLError
import xml.etree.ElementTree as ET
from collections import Counter

sys.path.insert(0, str(Path(__file__).parent / "python_lib"))
import mistune

LIMIT = 64 * 1024 * 1024
EXT = {".html", ".htm", ".xhtml", ".md", ".markdown", ".txt", ".epub"}


def uid():
    return uuid.uuid4().hex


def sha(b):
    return hashlib.sha256(b).hexdigest()


def ext(p):
    return PurePosixPath(p).suffix.lower()


def natural(s):
    return [
        (0, int(a)) if a.isdigit() and len(a) < 15 else (1, a.casefold())
        for a in re.split(r"(\d+)", s)
    ]


def decode(b):
    for enc in (["utf-16"] if b.startswith((b"\xff\xfe", b"\xfe\xff")) else []) + [
        "utf-8-sig",
        "gb18030",
        "big5",
    ]:
        try:
            return b.decode(enc)
        except UnicodeError:
            pass
    raise ValueError("文件编码无法识别，请另存为 UTF-8")


def unpack(b):
    if len(b) > LIMIT:
        raise ValueError("压缩文件超过 64 MB")
    try:
        f = zipfile.ZipFile(io.BytesIO(b))
        if (
            len(f.infolist()) > 8000
            or sum(x.file_size for x in f.infolist()) > 160 * 1024 * 1024
        ):
            raise ValueError("压缩包内容过大")
        return f
    except zipfile.BadZipFile as e:
        raise ValueError("不是有效的 EPUB 或 ZIP") from e


def raster(data):
    if not data or len(data) > 3 * 1024 * 1024:
        return ""
    for sig, t in [
        (b"\x89PNG\r\n\x1a\n", "png"),
        (b"\xff\xd8\xff", "jpeg"),
        (b"GIF8", "gif"),
        (b"RIFF", "webp"),
    ]:
        if data.startswith(sig):
            return "data:image/" + t + ";base64," + base64.b64encode(data).decode()
    return ""


def plain(s):
    return html.unescape(re.sub(r"<[^>]*>", "", s)).strip()


class Clean(HTMLParser):
    allowed = set(
        "h1 h2 h3 h4 h5 h6 p ul ol li em strong b i u s sup sub table tbody thead tr td th pre code blockquote br hr small figure figcaption".split()
    )
    ignore = set(
        "script style iframe object head nav aside footer template noscript form audio video".split()
    )

    def __init__(self, images=None):
        super().__init__()
        self.muted = []
        self.items = []
        self.images = images
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag in self.ignore:
            self.muted.append(tag)
        if self.muted:
            return
        if tag in ("img", "image") and self.images:
            url = self.images(
                d.get("src") or d.get("xlink:href") or d.get("href") or ""
            )
            if url:
                self.items.append('<img loading="lazy" src="' + url + '">')
        elif tag in self.allowed:
            self.items.append('<p class="body-p">' if tag == "p" else "<" + tag + ">")
        elif tag in ("div", "section", "article"):
            self.items.append("\n")

    def handle_endtag(self, tag):
        if self.muted:
            if tag == self.muted[-1]:
                self.muted.pop()
            return
        if tag in self.allowed and tag not in ("br", "hr"):
            self.items.append("</" + tag + ">")
        if tag in ("div", "section", "article", "p", "li", "tr", "br"):
            self.items.append("\n")

    def handle_data(self, data):
        if not self.muted:
            self.items.append(html.escape(data.replace("\x00", ""), quote=False))


def sections(raw, source, fallback, images=None):
    parser = Clean(images)
    parser.feed(raw)
    parser.close()
    s = "".join(parser.items).strip()
    heads = list(re.finditer(r"<h([1-3])>(.*?)</h\1>", s, re.S))
    level = min((int(m[1]) for m in heads), default=1)
    top = [m for m in heads if int(m[1]) == level]
    if len(top) <= 1 and sum(int(m[1]) == level + 1 for m in heads) > 1:
        top = [m for m in heads if int(m[1]) <= level + 1]
    points = [(m.start(), m.end(), plain(m[2])) for m in top]
    if not points or plain(s[: points[0][0]]):
        points.insert(0, (0, 0, fallback))
    else:
        points[0] = (0, points[0][1], points[0][2])
    out = []
    for i, (start, end, name) in enumerate(points):
        stop = points[i + 1][0] if i + 1 < len(points) else len(s)
        content = s[end:stop].strip()
        if not plain(content) and end == start and "<img" not in content:
            continue
        name = " ".join((name or fallback).split())[:240]
        body = (
            '<section class="chapter-section"><h1 class="chapter-title">'
            + html.escape(name)
            + "</h1>\n"
            + content
            + "</section>"
        )
        out.append(
            dict(
                title=name,
                source=source,
                body=body,
                text=plain(body),
                checksum=sha(body.encode()),
            )
        )
    return out


def xml(b):
    if len(b) > 6 * 1024 * 1024 or b"<!ENTITY" in b.upper():
        raise ValueError("电子书目录 XML 内容异常")
    return ET.fromstring(b)


def relative(path, href):
    return posixpath.normpath(
        posixpath.join(posixpath.dirname(path), unquote(href.split("#")[0]))
    )


def epub(data, source, meta):
    z = unpack(data)
    package = (
        xml(z.read("META-INF/container.xml")).find(".//{*}rootfile").get("full-path")
    )
    opf = xml(z.read(package))
    manifest = {
        m.get("id"): (relative(package, m.get("href", "")), m.get("properties", ""))
        for m in opf.findall(".//{*}manifest/{*}item")
    }
    for key, attr in [
        ("name", "title"),
        ("author", "creator"),
        ("publisher", "publisher"),
    ]:
        val = opf.findtext(".//{*}metadata/{*}" + attr)
        if val:
            meta[key] = val.strip()[:200]
    cover = next(
        (
            m.get("content")
            for m in opf.findall(".//{*}meta")
            if m.get("name") == "cover"
        ),
        None,
    )
    for k, (p, props) in manifest.items():
        if (
            k == cover
            or "cover-image" in props
            or PurePosixPath(p).stem.lower() == "cover"
        ) and p in z.NameToInfo:
            meta["cover"] = raster(z.read(p))
            if meta["cover"]:
                break
    labels = {}
    for path, props in manifest.values():
        if path not in z.NameToInfo:
            continue
        if ext(path) == ".ncx":
            for pt in xml(z.read(path)).findall(".//{*}navPoint"):
                target = pt.find("{*}content")
                if target is not None:
                    labels.setdefault(
                        relative(path, target.get("src", "")),
                        pt.findtext("{*}navLabel/{*}text"),
                    )
        if "nav" in props.split():
            for href, label in re.findall(
                r'<a\b[^>]*href=["\x27](.*?)["\x27][^>]*>(.*?)</a>',
                decode(z.read(path)),
                re.S | re.I,
            ):
                labels.setdefault(relative(path, href), plain(label))
    out = []
    used = 0
    for ref in opf.findall(".//{*}spine/{*}itemref"):
        path, props = manifest[ref.get("idref")]
        if "nav" in props.split() or ref.get("linear") == "no":
            continue

        def image(href):
            nonlocal used
            p = relative(path, href)
            if p not in z.NameToInfo or used > 20 * 1024 * 1024:
                return ""
            val = raster(z.read(p))
            used += len(val)
            return val

        if z.getinfo(path).flag_bits & 1:
            raise ValueError("不支持加密 EPUB")
        raw = decode(z.read(path))
        out.extend(
            sections(
                raw,
                source + "!" + path,
                labels.get(path) or PurePosixPath(path).stem,
                image,
            )
        )
        if len(out) > 4000:
            raise ValueError("章节数超出限制")
    return out


def parse_files(files):
    out = []
    meta = {}
    total = 0
    for path, buf in sorted(files.items(), key=lambda pair: natural(pair[0])):
        total += len(buf)
        if total > LIMIT:
            raise ValueError("每次导入的原文件总计不能超过 64 MB")
        typ = ext(path)
        if typ not in EXT:
            raise ValueError("不支持该文件类型")
        fallback = PurePosixPath(path).stem
        if typ == ".epub":
            try:
                out.extend(epub(buf, path, meta))
            except (
                AttributeError,
                ET.ParseError,
                KeyError,
                zipfile.BadZipFile,
                RuntimeError,
            ) as e:
                raise ValueError("EPUB 目录异常或文件已加密") from e
            continue
        text = decode(buf).replace("\r\n", "\n").replace("\r", "\n")
        if typ in (".md", ".markdown"):
            text = mistune.create_markdown(
                escape=True, plugins=["table", "strikethrough"]
            )(text)
        elif typ == ".txt":

            def para(line):
                heading = re.match(
                    r"^(?:第[零〇一二三四五六七八九十百千万两\d]+[部篇卷章节回讲]|chapter\s+\d+|序言|前言|后记|尾声|\d+[.、]\s*)",
                    line,
                    re.I,
                )
                tag = "h1" if heading and len(line) < 100 else "p"
                return f"<{tag}>" + html.escape(line) + f"</{tag}>"

            text = "\n".join(
                para(line.strip()) for line in text.splitlines() if line.strip()
            )
        else:
            title = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
            if title and len(files) == 1:
                meta["name"] = plain(title[1])[:150]
            if '<section id="chap-' in text:
                text = (
                    text[
                        text.index('<section id="chap-') : text.rindex("</section>")
                        + 10
                    ]
                    if "</section>" in text
                    else text
                )
            main = re.search(r"<main\b[^>]*>(.*?)</main>", text, re.I | re.S)
            if main:
                text = main[1]
        out.extend(sections(text, path, fallback))
    if not out:
        raise ValueError("未识别到可阅读的正文")
    if len(out) > 4000 or sum(len(c["body"].encode()) for c in out) > 120 * 1024 * 1024:
        raise ValueError("图书过大，请分卷导入")
    return meta, out


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("不支持重定向，请使用仓库的当前地址")


def fetch_repo(url, etag=""):
    m = re.fullmatch(
        r"https://github\.com/([a-zA-Z0-9-]+)/([a-zA-Z0-9_][\w.-]*)/?",
        url.strip(),
        re.ASCII,
    )
    if not m:
        raise ValueError("请输入公开 GitHub 仓库地址 https://github.com/作者/仓库")
    slug = m[1] + "/" + m[2].removesuffix(".git")
    target = "https://codeload.github.com/" + slug + "/zip/HEAD"
    exe = shutil.which("curl.exe" if os.name == "nt" else "curl")
    if exe:
        with tempfile.TemporaryDirectory() as tmp:
            headers = Path(tmp) / "headers"
            dest = Path(tmp) / "download"
            args = [
                exe,
                "-q",
                "--proto",
                "=https",
                "--fail",
                "--silent",
                "--show-error",
                "--max-time",
                "65",
                "--connect-timeout",
                "12",
                "--retry",
                "1",
                "--max-filesize",
                str(LIMIT),
                "-D",
                str(headers),
                "-o",
                str(dest),
            ]

            def get(head):
                res = subprocess.run(
                    args + (["-I"] if head else []) + [target],
                    capture_output=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                if res.returncode:
                    raise ValueError(
                        "GitHub 下载失败。请检查网络和公开仓库地址，压缩包须小于 64 MB。"
                        + res.stderr.decode("utf8", "replace")[-140:]
                    )
                m = re.findall("(?im)^etag: *([^\\r\\n]+)", headers.read_text("latin1"))
                return m[-1].strip() if m else ""

            if etag and get(True) == etag:
                return None
            etag = get(False)
            data = dest.read_bytes()
    else:
        data, etag = download(target, etag)
        if data is None:
            return None
    z = unpack(data)
    paths = {
        i.filename.partition("/")[2]: i.filename
        for i in z.infolist()
        if not i.is_dir()
        and ext(i.filename) in EXT
        and not any(x.startswith(".") for x in i.filename.split("/"))
    }
    if not paths:
        raise ValueError("仓库中没有支持的图书文件")
    return z, paths, etag


def download(target, etag):
    client = build_opener(NoRedirect())
    try:
        if etag:
            with client.open(Request(target, method="HEAD"), timeout=15) as r:
                if r.headers.get("ETag") == etag:
                    return None, etag
        with client.open(
            Request(target, headers={"User-Agent": "Ismism-Local-Reader"}), timeout=45
        ) as r:
            data = r.read(LIMIT + 1)
            etag = r.headers.get("ETag", "")
    except (URLError, OSError) as e:
        raise ValueError(
            "无法下载仓库，请检查地址和网络，或改用本地文件。" + str(e)
        ) from e
    return data, etag


def init(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY,meta TEXT NOT NULL,cover TEXT,source TEXT,etag TEXT,selection TEXT,stamp TEXT);
    CREATE TABLE IF NOT EXISTS chapters (id TEXT PRIMARY KEY,book TEXT NOT NULL,ord INTEGER,title TEXT,source TEXT,checksum TEXT,body TEXT,plain TEXT);
    CREATE INDEX IF NOT EXISTS book_chapters ON chapters(book,ord);
    """)


def catalog(db):
    result = []
    for key, meta, source, stamp, cover in db.execute(
        "select id,meta,source,stamp,length(cover) from books order by rowid"
    ):
        m = json.loads(meta)
        result.append(
            dict(
                m,
                slug=key,
                scope=key,
                label=m.get("series") or m.get("format", "图书"),
                repo=source,
                stamp=stamp,
                hasCover=bool(cover),
                chapters=[
                    dict(id=k, title=t)
                    for k, t in db.execute(
                        "select id,title from chapters where book=? order by ord",
                        (key,),
                    )
                ],
            )
        )
    return result


cache = {}


def stage_repo(url):
    result = fetch_repo(url)
    cache.clear()
    token = uid()
    cache[token] = (url, result)
    return {"token": token, "files": sorted(result[1], key=natural)}


def local_files(data):
    return {x["path"]: base64.b64decode(x["data"], validate=True) for x in data}


def signature(files):
    return sha(
        json.dumps(
            [(k, sha(v)) for k, v in sorted(files.items())], ensure_ascii=False
        ).encode()
    )


def reconcile(db, key, parts):
    old = db.execute(
        "select id,title,source,checksum,ord from chapters where book=? order by ord",
        (key,),
    ).fetchall()
    remaining = {x[0] for x in old}
    match = {}
    # Match content before title; never recycle a position for different text.
    for old_id, new_id in [
        (lambda r: r[3], lambda c: c["checksum"]),
        (lambda r: (r[2], r[1]), lambda c: (c["source"], c["title"])),
        (lambda r: r[1], lambda c: c["title"]),
    ]:
        buckets = {}
        for r in old:
            if r[0] in remaining:
                buckets.setdefault(old_id(r), []).append(r)
        counts = Counter(new_id(c) for i, c in enumerate(parts) if i not in match)
        for i, c in enumerate(parts):
            if i in match:
                continue
            k = new_id(c)
            rows = buckets.get(k, [])
            if len(rows) == counts[k] == 1:
                match[i] = rows[0]
                remaining.remove(rows[0][0])
    changes = dict(added=0, modified=0, removed=len(remaining), unchanged=0)
    for k in remaining:
        db.execute("delete from chapters where id=?", (k,))
    for i, c in enumerate(parts):
        r = match.get(i)
        if r and r[3] == c["checksum"]:
            changes["unchanged"] += 1
            if i != r[4] or c["source"] != r[2]:
                db.execute(
                    "update chapters set ord=?,source=? where id=?",
                    (i, c["source"], r[0]),
                )
            continue
        changes["modified" if r else "added"] += 1
        cid = r[0] if r else key + "_" + uid()
        db.execute(
            "insert or replace into chapters values (?,?,?,?,?,?,?,?)",
            (cid, key, i, c["title"], c["source"], c["checksum"], c["body"], c["text"]),
        )
    return changes


def fields(a):
    return {
        k: str(a[k]).strip()[:180]
        for k in (
            "name",
            "author",
            "series",
            "tags",
            "publisher",
            "category",
            "status",
            "order",
        )
        if a.get(k) is not None
    }


def save_book(db, a, add, backup):
    op = a["op"]
    key = a.get("id")
    row = db.execute(
        "select meta,source,etag,selection,stamp from books where id=?", (key,)
    ).fetchone()
    if op != "import" and not row:
        raise ValueError("该书不存在")
    if op == "import" and key:
        raise ValueError("新书不能指定已有 ID")
    if op in ("metadata", "archive"):
        m = json.loads(row[0])
        m.update(fields(a))
        if not m["name"]:
            raise ValueError("请填写书名")
        if op == "archive":
            m["archived"] = bool(a["archive"])
        db.execute("update books set meta=? where id=?", (json.dumps(m), key))
        if a.get("cover"):
            image = raster(base64.b64decode(a["cover"], validate=True))
            if not image:
                raise ValueError("封面请使用 3 MB 以内的 PNG、JPEG、GIF 或 WebP 文件")
            db.execute("update books set cover=? where id=?", (image, key))
        return dict(id=key)
    url = etag = ""
    paths = []
    if op == "update":
        _, url, etag, selection, stamp = row
        if not url:
            raise ValueError("本地图书没有远程更新源")
        result = fetch_repo(url, etag)
        if result is None:
            return dict(id=key, unchanged=True)
        paths = json.loads(selection)
    elif a.get("token"):
        if a["token"] not in cache:
            raise ValueError("仓库预览已过期，请重新读取")
        url, result = cache[a["token"]]
        paths = a.get("paths") or []
        if not paths:
            raise ValueError("请选择要导入的文件")
    if url:
        z, names, etag = result
        if any(p not in names for p in paths):
            raise ValueError("选定文件已移动，保留现有图书，请检查仓库")
        files = {p: z.read(names[p]) for p in paths}
    else:
        files = local_files(a["files"])
    sig = signature(files)
    if row and sig == row[4]:
        db.execute("update books set etag=? where id=?", (etag, key))
        return dict(id=key, unchanged=True)
    if not row and db.execute("select 1 from books where stamp=?", (sig,)).fetchone():
        raise ValueError("相同文件已经导入，请在图书馆或已归档中查看")
    meta, parts = parse_files(files)
    if not row:
        key = "b" + uid()
        cover = meta.pop("cover", "")
        meta.update({k: v for k, v in fields(a).items() if v})
        meta.setdefault(
            "format", ext(next(iter(files)))[1:].upper() if len(files) == 1 else "合集"
        )
        meta["name"] = meta.get("name") or PurePosixPath(next(iter(files))).stem
        if a.get("cover"):
            cover = raster(base64.b64decode(a["cover"], validate=True))
            if not cover:
                raise ValueError("封面格式无效")
        db.execute(
            "insert into books values(?,?,?,?,?,?,?)",
            (key, json.dumps(meta), cover, url, etag, json.dumps(paths), sig),
        )
        add(
            db,
            dict(
                kind="layer",
                scope=key,
                title="第一遍阅读",
                order=0,
                visible=True,
                opacity=80,
            ),
        )
    else:
        backup("before-update-" + str(time.time_ns()))
        db.execute("update books set etag=?,stamp=? where id=?", (etag, sig, key))
    return dict(id=key, **reconcile(db, key, parts))
