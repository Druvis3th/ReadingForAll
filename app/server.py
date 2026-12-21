import library, imports, base64
import threading
from functools import lru_cache
import gzip
import hashlib
import json
import os
import re
import sqlite3
import time
import uuid
import webbrowser
import zipfile
from contextlib import closing
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

APP = Path(__file__).resolve().parent
ROOT = APP.parent
HOME = Path(os.environ.get("ISM_HOME", ROOT))
DATA, VAULT = HOME / "data", HOME / "vault"
DATA.mkdir(parents=True, exist_ok=True)
VAULT.mkdir(parents=True, exist_ok=True)
DB = DATA / "ismism.db"
PORT = int(os.environ.get("ISM_PORT", "8765"))
HOST = f"127.0.0.1:{PORT}"
BASE = "http://" + HOST
schema = 1
EPOCH = uuid.uuid4().hex


def dump(x):
    return json.dumps(x, ensure_ascii=False)


def uid():
    return uuid.uuid4().hex


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def config():
    p = DATA / "backup-path.txt"
    return Path(p.read_text("utf8")) if p.exists() else DATA / "backups"


def verify(p):
    with closing(sqlite3.connect(p)) as db:
        if (
            db.execute("pragma integrity_check").fetchone()[0] != "ok"
            or db.execute("pragma user_version").fetchone()[0] != schema
        ):
            raise ValueError("备份不完整或版本不兼容")
        for (s,) in db.execute("select doc from versions"):
            json.loads(s)


def backup(name):
    path = config() / (name + ".db")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with closing(sqlite3.connect(DB)) as src, closing(sqlite3.connect(tmp)) as dst:
        src.backup(dst)
    if not name.startswith("upgrade"):
        verify(tmp)
    tmp.replace(path)
    return path.name


def scheduled():
    for prefix, fmt in [("day", "%Y-%m-%d"), ("week", "%G-%V"), ("month", "%Y-%m")]:
        name = datetime.now().strftime(prefix + "-" + fmt)
        if not (config() / (name + ".db")).exists():
            backup(name)


def latest(db):
    return {
        k: json.loads(s)
        for k, s, _ in db.execute("select id,doc,max(seq) from versions group by id")
    }


def add(db, x, force=False):
    key = x.get("id") or uid()
    if not re.fullmatch("[a-zA-Z0-9_-]{1,80}", key):
        raise ValueError("无效 ID")
    old = db.execute(
        "select doc from versions where id=? order by seq desc limit 1", (key,)
    ).fetchone()
    prev = json.loads(old[0]) if old else {}
    if not force and prev.get("rev", 0) != x.get("rev", 0):
        raise ValueError("内容已更新，请刷新后再试")
    t = max(int(time.time() * 1000), prev.get("at", 0) + 1)
    x = dict(
        x, id=key, rev=prev.get("rev", 0) + 1, at=t, created=prev.get("created", t)
    )
    db.execute("insert into versions(id,doc) values(?,?)", (key, dump(x)))
    return x


def init():
    with closing(sqlite3.connect(DB)) as db:
        v = db.execute("pragma user_version").fetchone()[0]
        if v > schema:
            raise ValueError("数据库版本过高")
        if v < schema and DB.stat().st_size:
            backup("upgrade-" + str(time.time_ns()))
        db.executescript("""create table if not exists versions(seq integer primary key,id text,doc text);
        create index if not exists byid on versions(id,seq);
        create table if not exists files(id text primary key,path text,hash text,rev integer);
        create table if not exists generated(path text primary key,hash text);
        pragma user_version=1;""")
        imports.init(db)
        if not any(
            x["kind"] == "layer" and not x.get("deleted") for x in latest(db).values()
        ):
            add(
                db,
                {
                    "kind": "layer",
                    "id": uid() if latest(db) else "first",
                    "title": "第一遍阅读",
                    "opacity": 80,
                    "visible": True,
                },
            )
        db.commit()
    try:
        scheduled()
    except OSError as e:
        print("备份目录不可用", e)


def safe(s):
    return re.sub(r'[\\/:*?"<>|\[\]#^\x00-\x1f]', "_", s).strip(" .")[:56] or "未命名"


def write(p, s):
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix("." + uid() + ".tmp")
    tmp.write_bytes(s.encode())
    tmp.replace(p)


def read(p):
    return p.read_text("utf-8-sig")


def under(p):
    return p.resolve().is_relative_to(VAULT.resolve())


def tags(x):
    return set(re.findall(r"(?:^|\s)#([\w/-]+)", x.get("text", "")))


def concepts(x):
    return set(re.findall(r"\[\[([^\]|]+)(?:\|.*?)?\]\]", x.get("text", "")))


def note_file(x):
    name = safe(x["title"])
    return (
        VAULT
        / ("03-概念词典" if x["kind"] == "concept" else "02-阅读笔记")
        / (name + ("" if x["kind"] == "concept" else "-" + x["id"][:8]) + ".md")
    )


def encode(x, docs, targets):
    end = "\n\n<!-- ism-context -->\n"
    if x.get("quote"):
        end += "> " + x["quote"].replace("\n", "\n> ") + "\n\n"
    if x.get("chapter"):
        end += f"[{x.get('chapterTitle', '阅读')}]({BASE}/#{x['chapter']})\n\n"
    for link in x.get("links", []):
        y = docs.get(link["id"])
        if y and not y.get("deleted"):
            target = (
                targets.get(y["id"], note_file(y))
                .relative_to(VAULT)
                .with_suffix("")
                .as_posix()
            )
            end += link["type"] + " [[" + target + "|" + y["title"] + "]]\n\n"
    return (
        "---\nism-id: "
        + x["id"]
        + "\n---\n# "
        + x["title"]
        + "\n\n"
        + x.get("text", "")
        + end
    )


def parse(s):
    m = re.match(
        r"^---\nism-id: ([\w-]+)\n---\n# ([^\n]*)\n\n(.*?)\n\n<!-- ism-context -->",
        s,
        re.DOTALL,
    )
    return m.groups() if m else None


def writable_layer(docs):
    active = [
        l
        for l in docs.values()
        if l["kind"] == "layer"
        and not l.get("scope")
        and not l.get("deleted")
        and not l.get("locked")
    ]
    active.sort(key=lambda l: (not l.get("visible", True), l.get("order", 0)))
    return active[0]["id"] if active else None


def validate_layers(docs, items):
    proposed = docs.copy()
    for n, x in enumerate(items):
        old = docs.get(x.get("id"), {})
        if old.get("kind") == "layer" and old.get("scope", "ismism") != x.get(
            "scope", "ismism"
        ):
            raise ValueError("不允许移动图层到另一本图书")
        if old and old["kind"] != x["kind"]:
            raise ValueError("不能改变记录类型")
        if x["kind"] == "layer" and x.get("deleted") and old.get("locked"):
            raise ValueError("请先解锁图层")
        proposed[x.get("id") or f"new-{n}"] = x
    if not any(
        x["kind"] == "layer" and not x.get("deleted") for x in proposed.values()
    ):
        raise ValueError("请至少保留一个图层。其他窗口可能已修改图层，请刷新。")
    for scope in {
        l.get("scope", "ismism") for l in docs.values() if l["kind"] == "layer"
    }:
        if not any(
            l["kind"] == "layer"
            and l.get("scope", "ismism") == scope
            and not l.get("deleted")
            for l in proposed.values()
        ):
            raise ValueError("每本书至少保留一个图层")
    for x in items:
        if x["kind"] != "note" or x.get("deleted"):
            continue
        layer = proposed.get(x.get("layer"), {})
        chapter = x.get("chapter") or ""
        scope = (
            chapter.split("_", 1)[0]
            if re.match(r"^b[a-f0-9]{32}_", chapter)
            else "ismism"
        )
        if chapter and scope != layer.get("scope", "ismism"):
            raise ValueError("请切换至该书的图层")
        if layer.get("kind") != "layer" or layer.get("deleted"):
            raise ValueError("目标图层已删除，请切换至有效图层")


def sync(db, decision):
    docs = latest(db)
    tracked = {k: (VAULT / p, h, r) for k, p, h, r in db.execute("select * from files")}
    generated = dict(db.execute("select * from generated"))
    found = {}
    issues = []
    conflicts = []
    changed = 0

    def track(k, p, s, r):
        db.execute(
            "insert or replace into files values(?,?,?,?)",
            (k, str(p.relative_to(VAULT)), digest(s), r),
        )

    for p in VAULT.rglob("*.md"):
        if not under(p) or any(a.startswith(".") for a in p.relative_to(VAULT).parts):
            continue
        if str(p.relative_to(VAULT)) in generated:
            continue
        s = read(p)
        m = parse(s)
        if m:
            found.setdefault(m[0], []).append((p, s, m))
        elif "ism-id:" in s or p in [a[0] for a in tracked.values()]:
            issues.append("格式已改变，保留原文件 " + str(p))
        elif (
            p.relative_to(VAULT).parts[0] in ("02-阅读笔记", "03-概念词典")
            or p.parent == VAULT
        ):
            layer_id = writable_layer(docs)
            if not layer_id and p.parent.name != "03-概念词典":
                issues.append("没有可写图层，已保留待导入文件 " + str(p))
                continue
            x = add(
                db,
                {
                    "kind": "concept" if p.parent.name == "03-概念词典" else "note",
                    "title": p.stem,
                    "text": s,
                    "layer": layer_id,
                },
            )
            docs[x["id"]] = x
            track(x["id"], p, s, 0)
            tracked[x["id"]] = (p, digest(s), 0)
            found[x["id"]] = [(p, s, (x["id"], x["title"], s))]
    for k, items in found.items():
        if k not in docs:
            issues.append("未知 ID，保留 " + str(items[0][0]))
    targets = {k: v[0][0] for k, v in found.items() if len(v) == 1}
    paths = {}
    for k, x in list(docs.items()):
        if x["kind"] not in ("note", "concept"):
            continue
        items = found.get(k, [])
        if len(items) > 1:
            issues.append("重复 ID " + k)
            continue
        p, h, r = tracked.get(k, (note_file(x), "", 0))
        if items:
            p, s, (_, title, body) = items[0]
            if k not in tracked:
                r = -1
        elif h:
            if p.exists():
                continue
            if x.get("deleted"):
                continue
            s = None
            title = x["title"]
            body = x.get("text", "")
        else:
            if x.get("deleted"):
                continue
            if p.exists():
                p = p.with_name(p.stem + "-" + k[:8] + ".md")
            if p.exists():
                issues.append("重名 " + str(p))
                continue
            s = None
        if not under(p):
            raise ValueError("文件路径越界")
        layer = docs.get(x.get("layer"), {})
        if x["kind"] == "note" and layer.get("deleted") and not x.get("deleted"):
            # Keep archived files intact, but don't export new ones or import edits.
            continue
        ext = (s is not None and digest(s) != h) or (h and s is None)
        if (
            ext
            and s is not None
            and s.split("<!-- ism-context -->", 1)[-1].strip()
            != encode(x, docs, targets).split("<!-- ism-context -->", 1)[-1].strip()
            and x["rev"] == r
        ):
            issues.append("引用区已修改，保留原文件，请把修改移到引用区上方 " + str(p))
            continue
        if ext:
            token = digest(str(x["rev"]) + str(s))
            if decision.get("id") == k and decision.get("token") == token:
                if decision["use"] == "merge":
                    x = add(
                        db,
                        dict(
                            x,
                            text=decision["text"],
                            title=decision["title"],
                            deleted=False,
                        ),
                    )
                elif decision["use"] == "external":
                    x = add(db, dict(x, text=body, title=title, deleted=s is None))
            elif layer.get("locked"):
                issues.append("图层已锁定，未导入 " + str(p))
                continue
            elif x["rev"] != r or x.get("deleted") or s is None:
                conflicts.append(
                    {
                        "id": k,
                        "token": token,
                        "title": title,
                        "text": body,
                        "deleted": s is None,
                        "path": str(p),
                    }
                )
                continue
            else:
                x = add(db, dict(x, title=title, text=body))
            docs[k] = x
        if x.get("deleted"):
            if s is not None:
                dest = VAULT / ".trash" / (uid() + "-" + p.name)
                dest.parent.mkdir(exist_ok=True)
                if not under(dest):
                    raise ValueError("路径越界")
                p.replace(dest)
            db.execute("delete from files where id=?", (k,))
            continue
        paths[k] = p
        new = encode(x, docs, targets)
        if s is None or x["rev"] != r or (ext and decision.get("id") == k):
            if (read(p) if p.exists() else None) != s:
                raise ValueError("文件正在编辑，请重试")
            if new != s:
                write(p, new)
                changed += 1
            s = new
        track(k, p, s, x["rev"])
    groups = {"首页": [], "05-待重新关联/待确认": []}
    for k, p in paths.items():
        x = docs[k]
        ref = (
            "[["
            + p.relative_to(VAULT).with_suffix("").as_posix()
            + "|"
            + x["title"]
            + "]]"
        )
        groups["首页"].append(ref)
        if x.get("chapter"):
            groups.setdefault(
                "01-原文摘录/"
                + safe(x["book"])
                + "/"
                + safe(x["chapterTitle"])
                + "-"
                + x["chapter"],
                [],
            ).append(ref + "\n\n> " + x.get("quote", "").replace("\n", "\n> "))
        for tag in tags(x):
            groups.setdefault("04-标签索引/" + safe(tag), []).append(ref)
        if x.get("pending"):
            groups["05-待重新关联/待确认"].append(ref)
    for key in generated:
        groups.setdefault(Path(key).with_suffix("").as_posix(), [])
    for name, lines in groups.items():
        p = VAULT / (name + ".md")
        key = str(p.relative_to(VAULT))
        if not under(p):
            raise ValueError("路径越界")
        new = "# " + p.stem + "\n\n" + "\n\n".join(lines) + "\n"
        if p.exists():
            old = read(p)
            if old == new:
                continue
            if digest(old) != generated.get(key):
                issues.append("索引已被修改，跳过 " + key)
                continue
        write(p, new)
        changed += 1
        db.execute("insert or replace into generated values(?,?)", (key, digest(new)))
    return {"changed": changed, "conflicts": conflicts, "issues": issues}


_last_sync = None


def sync_stamp(db):
    seq = db.execute("select coalesce(max(seq),0) from versions").fetchone()[0]
    return (
        EPOCH,
        seq,
        tuple(
            sorted(
                (str(p), p.stat().st_mtime_ns, p.stat().st_size)
                for p in VAULT.rglob("*.md")
                if not any(c.startswith(".") for c in p.relative_to(VAULT).parts)
            )
        ),
    )


def api(a):
    global EPOCH, _last_sync
    op = a["op"]
    if op == "repo":
        return imports.stage_repo(a["url"])
    if op in ("import", "update", "metadata", "archive"):
        with closing(sqlite3.connect(DB)) as db, db:
            return imports.save_book(db, a, add, backup)
    if op == "search":
        with closing(sqlite3.connect(DB)) as db:
            return library.query(ROOT, a, db, imports.catalog(db))
    if op == "chapters":
        _, bodies, _ = library.library(ROOT)
        result = {k: bodies[k] for k in a["ids"] if k in bodies}
        with closing(sqlite3.connect(DB)) as db:
            for k in a["ids"]:
                if k not in result:
                    row = db.execute(
                        "select body from chapters where id=?", (k,)
                    ).fetchone()
                    if row:
                        result[k] = row[0]
        return result
    if op in ("verify", "restore"):
        p = config() / a["name"]
        if p.parent != config() or p.suffix != ".db" or not p.is_file():
            raise ValueError("无效备份")
        verify(p)
        if op == "restore":
            backup("before-restore-" + str(time.time_ns()))
            with (
                closing(sqlite3.connect(p)) as src,
                closing(sqlite3.connect(DB)) as dst,
            ):
                src.backup(dst)
                imports.init(dst)
                EPOCH = uuid.uuid4().hex
                dst.execute("update files set rev=-1")
                dst.commit()
    if op == "portable":
        name = "portable-" + str(time.time_ns())
        snap = config() / backup(name)
        dst = snap.with_suffix(".zip")
        with zipfile.ZipFile(dst, "x", zipfile.ZIP_DEFLATED) as z:
            z.write(snap, "data/ismism.db")
            for f in [
                ROOT / "template.html",
                ROOT / "启动阅读器.bat",
                ROOT / "使用说明.md",
                APP / "server.py",
                APP / "library.py",
                APP / "imports.py",
                *(
                    p
                    for p in (APP / "python_lib").rglob("*")
                    if "__pycache__" not in p.parts
                ),
                *APP.glob("modules/*.js"),
                APP / "reader.js",
                APP / "reader.css",
                *APP.glob("vendor/*"),
                *ROOT.glob("ismism-*/*.html"),
            ]:
                if f.is_file():
                    z.write(f, f.relative_to(ROOT))
            for f in VAULT.rglob("*"):
                if (
                    f.is_file()
                    and under(f)
                    and not f.resolve().is_relative_to(config().resolve())
                ):
                    z.write(f, Path("vault") / f.relative_to(VAULT))
        with zipfile.ZipFile(dst) as z:
            if z.testzip():
                raise ValueError("压缩包校验失败")
        return {"path": str(dst)}
    if op == "backup":
        backup("manual-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    if op == "path":
        p = Path(a["path"])
        if not p.is_absolute():
            raise ValueError("请使用绝对路径")
        p.mkdir(parents=True, exist_ok=True)
        write(DATA / "backup-path.txt", str(p))
        backup("manual-" + str(time.time_ns()))
    if op in ("list", "backup", "path", "verify"):
        return {
            "path": str(config()),
            "files": [
                p.name
                for p in sorted(config().glob("*.db"), key=lambda p: -p.stat().st_mtime)
            ],
            "vault": str(VAULT),
        }
    with closing(sqlite3.connect(DB)) as db, db:
        extra = {}
        if op == "save":
            db.execute("BEGIN IMMEDIATE")
            docs = latest(db)
            validate_layers(docs, a["items"])
            for x in a["items"]:
                old = docs.get(x.get("id"), {})
                if x["kind"] == "note" and any(
                    docs.get(l, {}).get("locked")
                    for l in [old.get("layer"), x.get("layer")]
                ):
                    raise ValueError("请先解锁图层")
                y = add(db, x)
                docs[y["id"]] = y
                extra["saved"] = y["id"]
        if op == "sync":
            stamp = sync_stamp(db)
            if a.get("automatic") and stamp == _last_sync:
                extra = dict(changed=0, issues=[], conflicts=[])
            else:
                extra = sync(db, a.get("decision", {}))
                _last_sync = (
                    stamp
                    if not extra["issues"]
                    and not extra["conflicts"]
                    and sync_stamp(db) == stamp
                    else None
                )
        if op == "save" or op == "sync" and _last_sync is None:
            if op == "sync":
                docs = latest(db)
            names = {x["title"] for x in docs.values() if x["kind"] == "concept"}
            candidates = a["items"] if op == "save" else docs.values()
            for x in candidates:
                if not x.get("deleted"):
                    for name in concepts(x) - names:
                        add(db, {"kind": "concept", "title": name, "text": ""})
                        names.add(name)
        cursor = db.execute("select coalesce(max(seq),0) from versions").fetchone()[0]
        start = int(a.get("since", 0)) if a.get("epoch") == EPOCH else 0
        if not 0 <= start <= cursor:
            start = 0
        return dict(
            cursor=cursor,
            epoch=EPOCH,
            reset=start == 0,
            history=[
                json.loads(s)
                for (s,) in db.execute(
                    "select doc from versions where seq>? order by seq", (start,)
                )
            ],
            **extra,
        )


def page():
    template = (ROOT / "template.html").read_text("utf8")
    with closing(sqlite3.connect(DB)) as db:
        books = [
            dict(x, series="主义主义", category="哲学", order=i + 1)
            for i, x in enumerate(library.library(ROOT)[0])
        ] + imports.catalog(db)
    return (
        template.split("function shelf(){")[0]
        .replace("${books[c.v].name}", "${esc(books[c.v].name)}")
        .replace("${c.title}", "${esc(c.title)}")
        .replace("/*BOOKS*/", dump(books).replace("<", "\\u003c"))
        + """</script><link rel="stylesheet" href="/reader.css"><script src="/bundle.js"></script><script>boot()</script></html>"""
    ).encode()


class ReaderHTTPServer(ThreadingHTTPServer):
    request_queue_size = 48


# Only independent catalog and chapter reads may overlap writes.
write_lock = threading.RLock()

SCRIPTS = [APP / "vendor/markdown-it.min.js", APP / "reader.js"] + [
    APP / "modules" / (name + ".js")
    for name in (
        "navigation",
        "knowledge",
        "experience",
        "statistics",
        "layers",
        "highlights",
        "history",
        "books",
    )
]


@lru_cache(maxsize=8)
def asset_bytes(stamps, compressed):
    data = b"\n;\n".join(p.read_bytes() for p, _, _ in stamps)
    return gzip.compress(data, compresslevel=3) if compressed else data


class Handler(BaseHTTPRequestHandler):
    timeout = 12

    def asset(self, f):
        files = SCRIPTS if f is None else [f]
        stamps = tuple(
            (p, info.st_mtime_ns, info.st_size) for p in files if (info := p.stat())
        )
        compressed = "gzip" in self.headers.get("Accept-Encoding", "")
        etag = (
            '"' + hashlib.sha256(repr((stamps, compressed)).encode()).hexdigest() + '"'
        )
        cached = self.headers.get("If-None-Match") == etag
        body = b"" if cached else asset_bytes(stamps, compressed)
        self.send_response(304 if cached else 200)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "private, no-cache")
        self.send_header("Vary", "Accept-Encoding")
        if not cached:
            if compressed:
                self.send_header("Content-Encoding", "gzip")
            self.send_header(
                "Content-Type",
                ("text/css" if f and f.suffix == ".css" else "application/javascript")
                + "; charset=utf-8",
            )
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def send(self, body, kind="application/json", code=200):
        self.send_response(code)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            return self.send_error(403)
        path = unquote(self.path.split("?")[0])
        if path.startswith("/cover/"):
            with closing(sqlite3.connect(DB)) as db:
                row = db.execute(
                    "select cover from books where id=?", (path[7:],)
                ).fetchone()
                if row and row[0]:
                    header, blob = row[0].split(",", 1)
                    return self.send(base64.b64decode(blob), header.split(";")[0][5:])
            return self.send_error(404)
        if path == "/bundle.js":
            return self.asset(None)
        if path == "/":
            return self.send(page(), "text/html")
        if path == "/favicon.ico":
            return self.send(b"", "image/x-icon", 204)
        if path == "/health":
            return self.send(b"ismism-reader", "text/plain")
        if path == "/reader.css":
            return self.asset(APP / "reader.css")
        for f in [
            APP / "reader.js",
            APP / "reader.css",
            *APP.glob("vendor/*.js"),
            *APP.glob("modules/*.js"),
            *ROOT.glob("ismism-*/*.html"),
        ]:
            if path == "/" + (
                f.relative_to(ROOT).as_posix() if f.suffix == ".html" else f.name
            ):
                if f.suffix in (".js", ".css"):
                    return self.asset(f)
                return self.send(
                    f.read_bytes(),
                    {
                        ".js": "application/javascript",
                        ".css": "text/css",
                        ".html": "text/html",
                    }[f.suffix],
                )
        self.send_error(404)

    def do_POST(self):
        if (
            self.path != "/api"
            or self.headers.get("Origin") != BASE
            or self.headers.get("Host") != HOST
            or self.headers.get("Content-Type") != "application/json"
        ):
            return self.send_error(403)
        try:
            length = int(self.headers["Content-Length"])
            if not 0 < length < 96 * 1024 * 1024:
                raise ValueError("请求过大，单次导入请控制在 64 MB 内")
            args = json.loads(self.rfile.read(length))
            if args.get("op") in ("search", "chapters"):
                data = api(args)
            else:
                with write_lock:
                    data = api(args)
            self.send(dump(data).encode())
        except (
            ValueError,
            TypeError,
            KeyError,
            OSError,
            sqlite3.Error,
            zipfile.BadZipFile,
        ) as e:
            self.send(dump({"error": str(e)}).encode(), code=400)


if __name__ == "__main__":
    import urllib.request

    try:
        server = ReaderHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        if urllib.request.urlopen(BASE + "/health").read() == b"ismism-reader":
            webbrowser.open(BASE)
        else:
            raise
    else:
        init()
        server.timeout = 2
        if not os.getenv("ISM_HOME"):
            threading.Thread(target=webbrowser.open, args=(BASE,), daemon=True).start()
        last = time.time()
        while True:
            server.handle_request()
            if time.time() - last > 1800:
                try:
                    with write_lock:
                        scheduled()
                except (
                    ValueError,
                    TypeError,
                    KeyError,
                    OSError,
                    sqlite3.Error,
                    zipfile.BadZipFile,
                ) as e:
                    print(e)
                last = time.time()
