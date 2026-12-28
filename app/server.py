import library, imports, base64, pdf_store
import copy
import math
import shutil
import tempfile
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
import zlib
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
schema = 2
STATE_KEYS = (
    "progress",
    "reading_log",
    "favorites",
    "layer_orders",
    "last_read",
    "graph_layouts",
)
EPOCH = uuid.uuid4().hex


def dump(x):
    return json.dumps(x, ensure_ascii=False)


def uid():
    return uuid.uuid4().hex


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def config():
    p = DATA / "backup-path.txt"
    if p.exists():
        raw = p.read_text("utf8").strip()
        if raw:
            return Path(raw)
    return DATA / "backups"


PORTABLE_MAX_BYTES = 512 * 1024 * 1024
PORTABLE_MAX_ENTRIES = 20000
_schedule_meta = {
    "backupAt": 0,
    "error": "",
    "lastSync": 0,
    "conflicts": [],
    "issues": [],
}


def read_schedule():
    p = DATA / "schedule.json"
    raw = {}
    if p.exists():
        try:
            loaded = json.loads(p.read_text("utf8"))
            if isinstance(loaded, dict):
                raw = loaded
        except (OSError, ValueError):
            raw = {}
    interval = raw.get("interval", 30)
    try:
        interval = max(10, min(3600, int(interval)))
    except (TypeError, ValueError):
        interval = 30
    return {
        "raw": raw,
        "enabled": raw.get("enabled") is not False,
        "backup": raw.get("backup") is not False,
        "interval": interval,
        "restored": raw.get("restored") is True,
    }


def write_schedule(updates):
    cur = read_schedule()
    data = dict(cur["raw"])
    data["enabled"] = cur["enabled"]
    data["backup"] = cur["backup"]
    data["interval"] = cur["interval"]
    data["restored"] = cur["restored"]
    for key, val in updates.items():
        if key == "interval":
            data[key] = max(10, min(3600, int(val)))
        elif key in ("enabled", "backup", "restored"):
            data[key] = bool(val)
        else:
            data[key] = val
    write(DATA / "schedule.json", dump(data))
    return read_schedule()


def schedule_status():
    cur = read_schedule()
    return {
        "enabled": cur["enabled"],
        "backup": cur["backup"],
        "interval": cur["interval"],
        "restored": cur["restored"],
        "backupAt": _schedule_meta["backupAt"],
        "error": _schedule_meta["error"],
    }


def run_scheduled_backup():
    if not read_schedule()["backup"]:
        return
    try:
        scheduled()
        _schedule_meta["backupAt"] = int(time.time() * 1000)
        _schedule_meta["error"] = ""
    except (OSError, ValueError, sqlite3.Error) as e:
        _schedule_meta["error"] = str(e)
        raise


def verify(p):
    with closing(sqlite3.connect(p)) as db:
        version = db.execute("pragma user_version").fetchone()[0]
        if (
            db.execute("pragma integrity_check").fetchone()[0] != "ok"
            or version not in (1, 2)
        ):
            raise ValueError("备份不完整或版本不兼容")
        pdf_store.verify(db)
        for (s,) in db.execute("select doc from versions"):
            json.loads(s)
        if version == 2:
            for _, val in db.execute("select key,val from app_state"):
                json.loads(val)


def backup(name, *, directory=None, source=None):
    path = (directory or config()) / (name + ".db")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix("." + uid() + ".tmp")
    try:
        _copy_database(source or DB, tmp)
        verify(tmp)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
    return path.name


def _copy_database(src, dst):
    # A failed SQLite online backup rolls the destination transaction back.
    with closing(sqlite3.connect(src.resolve().as_uri() + "?mode=ro", uri=True)) as source, \
            closing(sqlite3.connect(dst)) as target:
        source.backup(target)


def upgrade_db(path=None):
    """Upgrade a restored/opened v1 database after taking a verified snapshot."""
    path = path or DB
    with closing(sqlite3.connect(path)) as db:
        version = db.execute("pragma user_version").fetchone()[0]
    if version > schema:
        raise ValueError("数据库版本过高")
    if version == 1:
        backup("upgrade-" + str(time.time_ns()), source=path)
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript(
                """create table if not exists app_state(
                    key text primary key,
                    val text not null,
                    updated_at integer not null
                );
                pragma user_version=2;"""
            )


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


def empty_state():
    return {
        "progress": {},
        "reading_log": {},
        "favorites": [],
        "layer_orders": {},
        "last_read": {"global": "", "byBook": {}},
        "graph_layouts": {},
    }


def read_state(db):
    state = empty_state()
    for key, val in db.execute("select key,val from app_state order by key"):
        if key in state:
            state[key] = json.loads(val)
    return state


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _state_value(key, value, mode):
    """Validate and copy one state value. Merge mode tolerates bad layout nodes."""
    if key in ("progress", "reading_log", "layer_orders"):
        want = str
        if key == "progress":
            want = None
        if not isinstance(value, dict):
            raise ValueError("状态 " + key + " 必须是 JSON 对象")
        out = {}
        for name, item in value.items():
            if not isinstance(name, str):
                raise ValueError("状态 " + key + " 的键必须是字符串")
            if key == "reading_log":
                if not isinstance(item, dict):
                    raise ValueError("reading_log 每个日期必须是 JSON 对象")
                inner = {}
                for chapter, v in item.items():
                    if not isinstance(chapter, str) or not _is_number(v):
                        raise ValueError("reading_log 的时长必须是有限数值")
                    inner[chapter] = v
                out[name] = inner
            elif key == "layer_orders":
                if not isinstance(item, list) or any(
                    not isinstance(v, str) for v in item
                ):
                    raise ValueError("layer_orders 每个作用域必须是字符串数组")
                out[name] = list(item)
            else:
                if not _is_number(item):
                    raise ValueError("progress 的进度必须是有限数值")
                out[name] = item
        return out
    if key == "favorites":
        if not isinstance(value, list) or any(not isinstance(v, str) for v in value):
            raise ValueError("favorites 必须是字符串数组")
        return list(value)
    if key == "last_read":
        if not isinstance(value, dict):
            raise ValueError("last_read 必须是 JSON 对象")
        if set(value) - {"global", "byBook"}:
            raise ValueError("last_read 只能包含 global 和 byBook")
        out = {"global": "", "byBook": {}}
        if "global" in value:
            if not isinstance(value["global"], str):
                raise ValueError("last_read.global 必须是字符串")
            out["global"] = value["global"]
        if "byBook" in value:
            books = value["byBook"]
            if not isinstance(books, dict) or any(
                not isinstance(k, str) or not isinstance(v, str)
                for k, v in books.items()
            ):
                raise ValueError("last_read.byBook 必须是字符串映射")
            out["byBook"] = dict(books)
        return out
    if key == "graph_layouts":
        if not isinstance(value, dict):
            raise ValueError("graph_layouts 必须是 JSON 对象")
        out = {}
        for layout, nodes in value.items():
            if not isinstance(layout, str):
                raise ValueError("graph_layouts 的布局名必须是字符串")
            if not isinstance(nodes, dict):
                if mode == "merge":
                    continue
                raise ValueError("graph_layouts 每个布局必须是节点对象")
            good = {}
            for node, pos in nodes.items():
                valid = (
                    isinstance(node, str)
                    and isinstance(pos, dict)
                    and _is_number(pos.get("x"))
                    and _is_number(pos.get("y"))
                )
                if valid:
                    good[node] = copy.deepcopy(pos)
                elif mode != "merge":
                    raise ValueError("graph_layouts 节点坐标必须含有限数值 x 和 y")
            out[layout] = good
        return out
    raise ValueError("不支持的状态键 " + str(key))


def _merge_missing_strings(target, incoming, empty=False):
    for key, val in incoming.items():
        if key not in target or (empty and target[key] == ""):
            target[key] = val


def merge_state(key, old, incoming):
    if key == "progress":
        out = dict(old)
        for chapter, val in incoming.items():
            if chapter not in out or val > out[chapter]:
                out[chapter] = val
        return out
    if key == "favorites":
        out = list(old)
        seen = set(out)
        for item in incoming:
            if item not in seen:
                seen.add(item)
                out.append(item)
        return out
    if key == "reading_log":
        out = {day: dict(items) for day, items in old.items()}
        for day, items in incoming.items():
            target = out.setdefault(day, {})
            for chapter, val in items.items():
                if chapter not in target or val > target[chapter]:
                    target[chapter] = val
        return out
    if key == "graph_layouts":
        out = {}
        for layout, nodes in old.items():
            if isinstance(nodes, dict):
                out[layout] = {
                    node: copy.deepcopy(pos)
                    for node, pos in nodes.items()
                    if isinstance(pos, dict)
                    and _is_number(pos.get("x"))
                    and _is_number(pos.get("y"))
                }
        for layout, nodes in incoming.items():
            target = out.setdefault(layout, {})
            for node, pos in nodes.items():
                if node not in target:
                    target[node] = copy.deepcopy(pos)
        return out
    if key == "layer_orders":
        out = {scope: list(order) for scope, order in old.items()}
        for scope, order in incoming.items():
            if scope not in out:
                out[scope] = list(order)
        return out
    if key == "last_read":
        out = {
            "global": old.get("global", ""),
            "byBook": dict(old.get("byBook", {})),
        }
        if incoming.get("global"):
            if not out["global"]:
                out["global"] = incoming["global"]
        _merge_missing_strings(out["byBook"], incoming.get("byBook", {}), empty=True)
        return out
    raise ValueError("不支持的状态键 " + str(key))


def state_set(patch, mode="replace"):
    if mode not in ("replace", "merge"):
        raise ValueError("mode 只能是 replace 或 merge")
    if not isinstance(patch, dict):
        raise ValueError("patch 必须是 JSON 对象")
    unknown = [key for key in patch if key not in STATE_KEYS]
    if unknown:
        raise ValueError("不支持的状态键 " + str(unknown[0]))
    prepared = {key: _state_value(key, value, mode) for key, value in patch.items()}
    with closing(sqlite3.connect(DB)) as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            state = read_state(db)
            now = db.execute(
                "select coalesce(max(updated_at),0) from app_state"
            ).fetchone()[0]
            now = max(int(time.time() * 1000), now + 1)
            for key, value in prepared.items():
                next_value = (
                    value if mode == "replace" else merge_state(key, state[key], value)
                )
                db.execute(
                    "insert into app_state(key,val,updated_at) values(?,?,?) "
                    "on conflict(key) do update set val=excluded.val,updated_at=excluded.updated_at",
                    (key, dump(next_value), now),
                )
                state[key] = next_value
            db.commit()
        except BaseException:
            db.rollback()
            raise
    return {"ok": True, "state": state}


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
    _recover_vault()
    with closing(sqlite3.connect(DB)) as db:
        v = db.execute("pragma user_version").fetchone()[0]
        if v > schema:
            raise ValueError("数据库版本过高")
        if v == 1 and DB.stat().st_size:
            backup("upgrade-" + str(time.time_ns()))
        db.executescript("""create table if not exists versions(seq integer primary key,id text,doc text);
        create index if not exists byid on versions(id,seq);
        create table if not exists files(id text primary key,path text,hash text,rev integer);
        create table if not exists generated(path text primary key,hash text);
        create table if not exists app_state(key text primary key,val text not null,updated_at integer not null);
        create table if not exists sync_context(id text primary key,hash text not null);
        pragma user_version=2;""")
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
        run_scheduled_backup()
    except (OSError, ValueError, sqlite3.Error) as e:
        print("备份目录不可用", e)


def safe(s):
    return re.sub(r'[\\/:*?"<>|\[\]#^\x00-\x1f]', "_", s).strip(" .")[:56] or "未命名"


def write(p, s):
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix("." + uid() + ".tmp")
    try:
        tmp.write_bytes(s.encode())
        tmp.replace(p)
    finally:
        tmp.unlink(missing_ok=True)


def read(p):
    return p.read_text("utf-8-sig")


def under(p):
    return p.resolve().is_relative_to(VAULT.resolve())


TAG_RE = re.compile(r"(?:^|\s)#([\w/-]+)")
CONTEXT_MARKER = "<!-- ism-context -->"


def tags(x):
    return set(TAG_RE.findall(x.get("text") or ""))


def concepts(x):
    return set(re.findall(r"\[\[([^\]|]+)(?:\|.*?)?\]\]", x.get("text", "")))


def note_file(x):
    name = safe(x["title"])
    return (
        VAULT
        / ("03-概念词典" if x["kind"] == "concept" else "02-阅读笔记")
        / (name + ("" if x["kind"] == "concept" else "-" + x["id"][:8]) + ".md")
    )


def _yaml_scalar(raw):
    value = raw.strip()
    if value[:1] in ("'", '"'):
        quote = value[0]
        close = value.find(quote, 1)
        if close > 0:
            return value[1:close]
    comment = re.search(r"\s+#", value)
    if comment:
        value = value[: comment.start()].rstrip()
    return value


def split_frontmatter(s):
    """Return (inner_lines, closing_line_index, all_lines), or None."""
    if not s.startswith("---\n"):
        return None
    lines = s.split("\n")
    for i in range(1, len(lines)):
        if lines[i] == "---":
            return lines[1:i], i, lines
    return None


def _frontmatter_info(block):
    """Extract system fields; return (ism-id or None, routes, preserved text)."""
    ident = None
    routes = {}
    kept = []
    for line in block:
        m = re.match(r"^(ism-id|book|layer)\s*:(.*)$", line)
        if not m:
            kept.append(line)
            continue
        key, value = m.group(1), _yaml_scalar(m.group(2))
        if key == "ism-id":
            if ident is None:
                ident = value
        else:
            routes[key] = value
    frontmatter = "\n".join(kept).strip("\n")
    return ident, routes, frontmatter


def _reference_path(doc, targets):
    path = targets.get(doc["id"]) or note_file(doc)
    return path.relative_to(VAULT).with_suffix("").as_posix()


def _context(x, docs, targets, backlinks=True):
    end = "\n\n<!-- ism-context -->\n"
    if x.get("quote"):
        end += "> " + x["quote"].replace("\n", "\n> ") + "\n\n"
    if x.get("chapter"):
        target = x["chapter"]
        title = x.get("chapterTitle", "阅读")
        if isinstance(x.get("pdfBoxes"), list) or isinstance(x.get("pdfRect"), list):
            target += "?mark=" + x["id"]
            title = title.replace("[", "［").replace("]", "］").replace("\n", " ")
        end += f"[{title}]({BASE}/#{target})\n\n"
    seen = set()
    for link in x.get("links", []) or []:
        y = docs.get(link["id"])
        key = (link.get("type", ""), link.get("id"))
        if y and not y.get("deleted") and key not in seen:
            seen.add(key)
            end += (
                link.get("type", "")
                + " [["
                + _reference_path(y, targets)
                + "|"
                + y["title"]
                + "]]\n\n"
            )
    if backlinks:
        sources = sorted(
            docs.values(), key=lambda d: (d.get("created") or 0, str(d.get("id", "")))
        )
        for source in sources:
            if source.get("kind") not in ("note", "concept") or source.get(
                "deleted"
            ):
                continue
            seen_back = set()
            for link in source.get("links", []) or []:
                if link.get("id") != x["id"]:
                    continue
                relation = link.get("type", "")
                if relation in seen_back:
                    continue
                seen_back.add(relation)
                end += (
                    "被引用（"
                    + relation
                    + "） [["
                    + _reference_path(source, targets)
                    + "|"
                    + source["title"]
                    + "]]\n\n"
                )
    return end


def encode(x, docs, targets):
    frontmatter = (x.get("frontmatter") or "").replace("\r\n", "\n").replace(
        "\r", "\n"
    ).strip("\n")
    head = "---\nism-id: " + x["id"] + "\n"
    if frontmatter:
        head += frontmatter + "\n"
    head += "---\n# " + x["title"] + "\n\n" + (x.get("text") or "")
    return (
        head
        + _context(x, docs, targets, backlinks=True)
    )


def parse_document(s):
    """Parse a managed Markdown note, including optional multi-line frontmatter."""
    block = split_frontmatter(s)
    if block is None:
        return None
    inner, end, lines = block
    ident, routes, frontmatter = _frontmatter_info(inner)
    if not ident or not re.fullmatch(r"[\w-]+", ident):
        return None
    rest = "\n".join(lines[end + 1 :])
    if not rest.startswith("# "):
        return None
    title, sep, tail = rest[2:].partition("\n")
    if not sep or not tail.startswith("\n"):
        return None
    content = tail[1:]
    marker = "\n\n" + CONTEXT_MARKER
    if marker not in content:
        return None
    body = content.split(marker, 1)[0]
    return {
        "id": ident,
        "title": title,
        "text": body,
        "frontmatter": frontmatter,
        "routes": routes,
    }


def parse(s):
    doc = parse_document(s)
    return (doc["id"], doc["title"], doc["text"]) if doc else None


def parse_raw_markdown(s):
    """Parse optional routing/YAML from a new, not-yet-managed Markdown file."""
    block = split_frontmatter(s)
    if block is None:
        return {"routes": {}, "frontmatter": "", "text": s}
    inner, end, lines = block
    _, routes, frontmatter = _frontmatter_info(inner)
    return {
        "routes": routes,
        "frontmatter": frontmatter,
        "text": "\n".join(lines[end + 1 :]).lstrip("\n"),
    }


def writable_layer(docs):
    layers = [
        l
        for l in docs.values()
        if l["kind"] == "layer"
        and not l.get("deleted")
        and not l.get("locked")
        and l.get("visible") is not False
    ]
    layers.sort(
        key=lambda l: (
            l.get("order") or 0,
            l.get("created") or 0,
            str(l.get("id", "")),
        )
    )
    base = [l for l in layers if (l.get("scope") or "ismism") == "ismism"]
    chosen = (base or layers or [None])[0]
    return chosen["id"] if chosen else None


def _route_book(docs, db, value):
    scopes = set()
    aliases = {"ismism", "红色经典", "主义主义"}
    try:
        aliases.update(library.series_meta(ROOT)["legacySeriesAliases"])
        for book in library.library(ROOT)[0]:
            if value in (book.get("name"), book.get("slug")):
                scopes.add("ismism")
    except Exception:
        pass
    if value in aliases:
        scopes.add("ismism")
    for book in imports.catalog(db):
        if value in (book.get("name"), book.get("slug")):
            scopes.add(book.get("scope") or book["slug"])
    if not scopes:
        return None, "图书「" + value + "」不存在"
    if len(scopes) > 1:
        return None, "图书「" + value + "」存在歧义"
    return next(iter(scopes)), None


def _layer_in_scope(docs, value, scope=None):
    layers = [
        l
        for l in docs.values()
        if l.get("kind") == "layer"
        and (scope is None or (l.get("scope") or "ismism") == scope)
    ]
    exact = [l for l in layers if str(l.get("id")) == value]
    candidates = exact or [l for l in layers if l.get("title") == value]
    if not candidates:
        return None, "图层「" + value + "」不存在"
    if len(candidates) > 1:
        return None, "图层「" + value + "」存在歧义"
    layer = candidates[0]
    if layer.get("deleted"):
        return None, "图层「" + value + "」已删除"
    if layer.get("locked"):
        return None, "图层「" + value + "」已锁定"
    return layer["id"], None


def _first_writable(docs, scope=None):
    layers = [
        l
        for l in docs.values()
        if l.get("kind") == "layer"
        and not l.get("deleted")
        and not l.get("locked")
        and l.get("visible") is not False
        and (scope is None or (l.get("scope") or "ismism") == scope)
    ]
    layers.sort(
        key=lambda l: (
            l.get("order") or 0,
            l.get("created") or 0,
            str(l.get("id", "")),
        )
    )
    return layers[0]["id"] if layers else None


def route_new_note(docs, routes, db):
    """Resolve a new Markdown note's target layer, or return a user-facing error."""
    explicit = "book" in routes or "layer" in routes
    if not explicit:
        layer_id = writable_layer(docs)
        return (
            (layer_id, None)
            if layer_id
            else (None, "没有可写图层")
        )
    scope = None
    if "book" in routes:
        scope, error = _route_book(docs, db, routes["book"])
        if error:
            return None, error
    if "layer" in routes:
        return _layer_in_scope(docs, routes["layer"], scope)
    layer_id = _first_writable(docs, scope)
    if not layer_id:
        return None, "图书「" + routes["book"] + "」没有可写图层"
    return layer_id, None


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


def _context_tail(text):
    return text.split(CONTEXT_MARKER, 1)[-1].strip()


def _without_backlinks(tail):
    return "\n".join(
        line for line in tail.splitlines() if not line.startswith("被引用（")
    ).strip()


def sync(db, decision):
    db.execute(
        "create table if not exists sync_context(id text primary key, hash text not null)"
    )
    docs = latest(db)
    tracked = {k: (VAULT / p, h, r) for k, p, h, r in db.execute("select * from files")}
    generated = dict(db.execute("select * from generated"))
    previous_context = dict(db.execute("select id,hash from sync_context"))
    db.execute("create table if not exists detached_notes(id text primary key)")
    detached = {row[0] for row in db.execute("select id from detached_notes")}
    found = {}
    issues = []
    conflicts = []
    changed = 0

    def track(k, p, s, r, context_hash=None):
        db.execute(
            "insert or replace into files values(?,?,?,?)",
            (k, str(p.relative_to(VAULT)), digest(s), r),
        )
        if context_hash is not None:
            db.execute(
                "insert or replace into sync_context(id,hash) values(?,?)",
                (k, context_hash),
            )

    for p in VAULT.rglob("*.md"):
        if not under(p) or any(a.startswith(".") for a in p.relative_to(VAULT).parts):
            continue
        if str(p.relative_to(VAULT)) in generated:
            continue
        s = read(p)
        m = parse_document(s)
        if m:
            found.setdefault(m["id"], []).append((p, s, m))
        elif "ism-id:" in s or p in [a[0] for a in tracked.values()]:
            issues.append("格式已改变，保留原文件 " + str(p))
        elif (
            p.relative_to(VAULT).parts[0] in ("02-阅读笔记", "03-概念词典")
            or p.parent == VAULT
        ):
            raw = parse_raw_markdown(s)
            concept_dir = p.relative_to(VAULT).parts[0] == "03-概念词典"
            layer_id = None
            if not concept_dir:
                layer_id, route_error = route_new_note(docs, raw["routes"], db)
                if not layer_id:
                    issues.append(route_error + "，已保留 " + str(p))
                    continue
            fields = {
                "kind": "concept" if concept_dir else "note",
                "title": p.stem,
                "text": raw["text"],
                "frontmatter": raw["frontmatter"],
            }
            if layer_id:
                fields["layer"] = layer_id
            x = add(db, fields)
            docs[x["id"]] = x
            track(x["id"], p, s, 0)
            tracked[x["id"]] = (p, digest(s), 0)
            found[x["id"]] = [
                (
                    p,
                    s,
                    {
                        "id": x["id"],
                        "title": x["title"],
                        "text": x.get("text", ""),
                        "frontmatter": x.get("frontmatter", ""),
                    },
                )
            ]
    for k, items in found.items():
        if k not in docs and k not in detached:
            issues.append("未知 ID，保留 " + str(items[0][0]))
    targets = {k: v[0][0] for k, v in found.items() if len(v) == 1}
    active = {}
    for k, x in list(docs.items()):
        if x["kind"] not in ("note", "concept"):
            continue
        items = found.get(k, [])
        if len(items) > 1:
            issues.append("重复 ID " + k)
            continue
        p, h, r = tracked.get(k, (note_file(x), "", 0))
        if items:
            p, s, parsed = items[0]
            title, body = parsed["title"], parsed["text"]
            frontmatter = parsed.get("frontmatter", "")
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
            frontmatter = x.get("frontmatter") or ""
        else:
            if x.get("deleted"):
                continue
            if p.exists():
                p = p.with_name(p.stem + "-" + k[:8] + ".md")
            if p.exists():
                issues.append("重名 " + str(p))
                continue
            s = None
            title = x["title"]
            body = x.get("text", "")
            frontmatter = x.get("frontmatter") or ""
        if not under(p):
            raise ValueError("文件路径越界")
        layer = docs.get(x.get("layer"), {})
        if x["kind"] == "note" and layer.get("deleted") and not x.get("deleted"):
            # Keep archived files intact, but don't export new ones or import edits.
            continue
        ext = (s is not None and digest(s) != h) or (h and s is None)
        if ext and s is not None:
            actual_tail = _context_tail(s)
            new_tail = _context_tail(_context(x, docs, targets, backlinks=True))
            if digest(actual_tail) != digest(new_tail):
                prev = previous_context.get(k)
                if prev is None:
                    forward_hash = digest(
                        _context_tail(_context(x, docs, targets, backlinks=False))
                    )
                    generated_context = (
                        digest(actual_tail) == forward_hash
                        or digest(_without_backlinks(actual_tail)) == forward_hash
                    )
                else:
                    generated_context = digest(actual_tail) == prev
                if not generated_context:
                    issues.append(
                        "引用区已修改，保留原文件，请把修改移到引用区上方 " + str(p)
                    )
                    continue
        if ext:
            token = digest(str(x["rev"]) + str(s))
            if decision.get("id") == k and decision.get("token") == token:
                if decision["use"] == "merge":
                    nx = dict(
                        x,
                        text=decision["text"],
                        title=decision["title"],
                        deleted=False,
                    )
                    if s is not None:
                        nx["frontmatter"] = frontmatter
                    x = add(db, nx)
                elif decision["use"] == "external":
                    nx = dict(x, text=body, title=title, deleted=s is None)
                    if s is not None:
                        nx["frontmatter"] = frontmatter
                    x = add(db, nx)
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
            elif s is not None and (
                title != x["title"]
                or body != (x.get("text") or "")
                or frontmatter != (x.get("frontmatter") or "")
            ):
                nx = dict(x, title=title, text=body, frontmatter=frontmatter)
                x = add(db, nx)
        docs[k] = x
        if x.get("deleted"):
            if s is not None:
                dest = VAULT / ".trash" / (uid() + "-" + p.name)
                dest.parent.mkdir(exist_ok=True)
                if not under(dest):
                    raise ValueError("路径越界")
                p.replace(dest)
            db.execute("delete from files where id=?", (k,))
            db.execute("delete from sync_context where id=?", (k,))
            continue
        active[k] = (x, p, s)
    paths = {}
    for k, (x, p, s) in active.items():
        new = encode(x, docs, targets)
        if new != s:
            if (read(p) if p.exists() else None) != s:
                raise ValueError("文件正在编辑，请重试")
            write(p, new)
            changed += 1
            s = new
        track(k, p, s, x["rev"], digest(_context_tail(new)))
        paths[k] = p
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
        for tag in sorted(tags(x)):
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


def _safe_zip_rel(raw):
    if not isinstance(raw, str) or not raw:
        raise ValueError("压缩包路径无效")
    if "\\" in raw or raw.startswith("/") or ":" in raw or "\x00" in raw:
        raise ValueError("压缩包包含非法路径")
    parts = [p for p in raw.split("/") if p != ""]
    if not parts or any(p in (".", "..") for p in parts):
        raise ValueError("压缩包包含越界路径")
    return "/".join(parts)


def _check_backup_dir(directory):
    if directory.resolve().is_relative_to(VAULT.resolve()):
        raise ValueError("请将备份目录放在知识库目录之外，避免恢复时丢失备份")


def _archive_vault(dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if VAULT.exists():
        shutil.copytree(VAULT, dst)
    else:
        dst.mkdir(parents=True, exist_ok=True)


def _prepare_restore(path, receipt=None):
    # Finish every upgrade and reset on the staged copy, never on the live DB.
    verify(path)
    upgrade_db(path)
    with closing(sqlite3.connect(path)) as db, db:
        imports.init(db)
        db.execute("update files set rev=-1")
        if receipt:
            db.execute("create table if not exists vault_restore(token text not null)")
            db.execute("delete from vault_restore")
            db.execute("insert into vault_restore values(?)", (receipt,))
    verify(path)


def _recover_vault():
    # A process exit can fall between the two folder renames and the atomic
    # SQLite commit. The receipt travels in that same commit.
    pending = DATA / "vault-restore.pending"
    if not pending.exists():
        return
    raw = pending.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    raw_token = raw.strip()
    if not re.fullmatch(rb"[0-9a-f]{32}", raw_token):
        raise ValueError("知识库恢复标记异常，请检查备份与 " + str(pending))
    token = raw_token.decode("ascii")
    previous = VAULT.with_name("vault-previous-" + token)
    if previous.exists():
        if not DB.is_file():
            raise ValueError("恢复期间数据库丢失，原知识库在 " + str(previous))
        with closing(sqlite3.connect(DB)) as db:
            committed = db.execute("select 1 from sqlite_master where type='table' "
                                   "and name='vault_restore'").fetchone() and db.execute(
                "select 1 from vault_restore where token=?", (token,)).fetchone()
        if not committed:
            if VAULT.exists():
                VAULT.rename(VAULT.with_name("vault-interrupted-" + token))
            previous.rename(VAULT)
    # On interrupted runs retain any displaced directory for inspection.
    pending.unlink()


def _install_restore(path, incoming=None, token=None):
    _check_backup_dir(config())
    stamp = str(time.time_ns())
    moving = incoming is not None
    backup(("before-import-" if moving else "before-restore-") + stamp)
    if moving:
        if VAULT.is_symlink() or getattr(VAULT, "is_junction", lambda: False)():
            raise ValueError("知识库为目录链接，请先将知识库移回本机目录")
        pending = DATA / "vault-restore.pending"
        if pending.exists():
            raise ValueError("上次迁移未完成，请重启阅读器后重试")
        previous = VAULT.with_name("vault-previous-" + token)
        _archive_vault(config() / ("vault-before-import-" + stamp))
    paused = read_schedule()["restored"]
    write_schedule({"restored": True})
    try:
        if moving:
            write(pending, token)
            VAULT.rename(previous)
            incoming.rename(VAULT)
        _copy_database(path, DB)
    except Exception:
        if moving:
            try:
                if previous.exists():
                    if not incoming.exists():
                        VAULT.rename(incoming)
                    previous.rename(VAULT)
                pending.unlink(missing_ok=True)
            except OSError as error:
                raise OSError("请关闭占用知识库的应用并重启阅读器，原目录在 " + str(previous)) from error
        if not paused:
            write_schedule({"restored": False})
        raise
    if moving:
        # The snapshot and its vault archive are already complete. Failure to
        # remove redundant files must not report a committed import as failed.
        try:
            pending.unlink()
            shutil.rmtree(previous)
        except OSError:
            pass


def _raise_recovery_error(action, err, backup_dir=None):
    msg = str(err).strip() or "操作失败"
    if "原书库未受影响" in msg or "原目录在" in msg:
        raise err
    guidance = {
        "path": "原书库未受影响，请点击「更改目录」检查磁盘空间并选择知识库外可写的本地目录后重试。",
        "backup": "原书库未受影响（数据库快照仅替换数据库并保留当前知识库文件），请检查磁盘空间，或在「设置与备份」点击「更改目录」选择可写目录后重试。",
        "portable": "原书库未受影响（整库迁移包包含数据库和知识库），请检查磁盘空间，或在「设置与备份」点击「更改目录」选择可写目录后重试。",
        "verify": "原书库未受影响（数据库快照仅替换数据库并保留当前知识库文件），请改选其他已校验的数据库备份，或确认备份目录后重试。",
        "restore": "原书库未受影响（数据库快照仅替换数据库并保留当前知识库文件），请改选其他已校验的数据库备份，或确认备份目录后重试。",
        "import_portable": "原书库未受影响（整库迁移包会替换数据库和知识库，导入前自动备份二者），请确认迁移包完整有效、重新导出后再试，或使用数据库快照恢复。",
        "delete_book": "删除未执行，原书库未受影响（删除前需在备份目录生成整库快照，恢复备份会回滚整个书库），请检查磁盘空间或在「设置与备份」更改备份目录后重试。",
    }.get(action, "原书库未受影响，请检查备份目录与磁盘空间后重试。")
    if backup_dir is None:
        try:
            backup_dir = config()
        except OSError:
            backup_dir = None
    loc = str(backup_dir) if backup_dir else ""
    if loc and loc not in msg:
        guidance = f"{guidance}当前备份目录：{loc}。"
    sep = "" if msg.endswith(("。", "！", "!", ".", "；", ";")) else "。"
    formatted = msg + sep + guidance
    cls = type(err)
    if issubclass(cls, sqlite3.OperationalError):
        raise sqlite3.OperationalError(formatted) from err
    if issubclass(cls, sqlite3.Error):
        raise sqlite3.DatabaseError(formatted) from err
    if issubclass(cls, (zipfile.BadZipFile, zlib.error, EOFError)):
        raise zipfile.BadZipFile(formatted) from err
    if issubclass(cls, OSError):
        raise OSError(formatted) from err
    raise ValueError(formatted) from err


def _backup_listing(verified=None):
    base = config()
    try:
        base.mkdir(parents=True, exist_ok=True)
        raw_paths = list(base.iterdir())
    except OSError as e:
        if verified is not None:
            raise
        return {
            "path": str(base),
            "files": [],
            "portables": [],
            "sizes": {},
            "lastVerified": None,
            "vault": str(VAULT),
            "pathError": (
                f"当前备份目录不可用（{base}：{e}）。原书库未受影响，"
                "请在「设置与备份」点击「更改目录」选择知识库外可写的本地目录。"
            ),
        }
    record = DATA / "last-verified.json"
    if verified:
        stat = verified.stat()
        proof = dict(path=str(verified), size=stat.st_size, modified=str(stat.st_mtime_ns),
                     at=int(time.time() * 1000))
        write(record, dump(proof))
    else:
        try:
            proof = json.loads(read(record))
            if not isinstance(proof, dict):
                proof = {}
        except (OSError, ValueError):
            proof = {}
    entries, last = [], None
    for path in raw_paths:
        if path.suffix.lower() not in (".db", ".zip") or not path.is_file():
            continue
        stat = path.stat()
        entries.append((stat.st_mtime_ns, path.name, stat.st_size))
        if (str(path) == proof.get("path") and proof.get("modified") == str(stat.st_mtime_ns)
                and proof.get("size") == stat.st_size and type(proof.get("at")) is int):
            last = dict(name=path.name, at=proof["at"])
    entries.sort(reverse=True)
    return {
        "path": str(base),
        "files": [name for _, name, _ in entries if name.lower().endswith(".db")],
        "portables": [name for _, name, _ in entries if name.lower().endswith(".zip")],
        "sizes": {name: size for _, name, size in entries},
        "lastVerified": last,
        "vault": str(VAULT),
        "pathError": "",
    }


def import_portable_zip(zip_path):
    global EPOCH, _last_sync
    zip_path = Path(zip_path)
    if not zip_path.is_file():
        raise ValueError("找不到迁移包文件")
    if zip_path.stat().st_size > PORTABLE_MAX_BYTES:
        raise ValueError("迁移包超过 512 MB 上限")
    with zipfile.ZipFile(zip_path, "r") as z:
        names = set(z.namelist())
        source = "legacy"
        if "manifest.json" in names:
            raw_manifest = z.read("manifest.json")
            if len(raw_manifest) > 1024 * 1024:
                raise ValueError("manifest.json 异常过大")
            manifest = json.loads(raw_manifest.decode("utf-8"))
            if not isinstance(manifest, dict) or manifest.get("format") != "study-portable-2":
                raise ValueError("不支持的迁移包格式")
            db_rel = _safe_zip_rel(manifest.get("dbPath"))
            vault_rel = _safe_zip_rel(manifest.get("vaultPath"))
            source = str(manifest.get("source") or "unknown")
        else:
            if "data/ismism.db" in names:
                db_rel, vault_rel = "data/ismism.db", "vault"
            elif "profile/data/ismism.db" in names:
                db_rel, vault_rel = "profile/data/ismism.db", "profile/vault"
            else:
                raise ValueError("迁移包缺少数据库文件")
        vault_prefix = vault_rel.rstrip("/") + "/"
        subset = []
        for info in z.infolist():
            fname = info.filename
            if fname != db_rel and not fname.startswith(vault_prefix):
                continue
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError("迁移包包含不支持的符号链接")
            subset.append(info)
        if len(subset) > PORTABLE_MAX_ENTRIES:
            raise ValueError("迁移包数据条目超过上限")
        with tempfile.TemporaryDirectory(prefix="ism-import-", dir=str(DATA)) as tmp:
            tmp_root = Path(tmp).resolve()
            tmp_db = tmp_root / "ismism.db"
            tmp_vault = tmp_root / "vault"
            tmp_vault.mkdir(parents=True, exist_ok=True)
            total_bytes = 0
            got_db = False
            for info in subset:
                if info.is_dir():
                    rel_dir = info.filename[len(vault_prefix) :].rstrip("/")
                    if rel_dir:
                        safe_dir = _safe_zip_rel(rel_dir)
                        dest_dir = (tmp_vault / safe_dir).resolve()
                        if not dest_dir.is_relative_to(tmp_vault.resolve()):
                            raise ValueError("压缩包包含越界路径")
                        dest_dir.mkdir(parents=True, exist_ok=True)
                    continue
                if info.filename == db_rel:
                    target = tmp_db
                    got_db = True
                else:
                    rel = _safe_zip_rel(info.filename[len(vault_prefix) :])
                    target = (tmp_vault / rel).resolve()
                    if not target.is_relative_to(tmp_vault.resolve()):
                        raise ValueError("压缩包包含越界路径")
                    target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(info, "r") as src_f, open(target, "wb") as dst_f:
                    while True:
                        chunk = src_f.read(65536)
                        if not chunk:
                            break
                        total_bytes += len(chunk)
                        if total_bytes > PORTABLE_MAX_BYTES:
                            raise ValueError("迁移包解压数据超过 512 MB 上限")
                        dst_f.write(chunk)
            if not got_db or not tmp_db.is_file():
                raise ValueError("迁移包缺少有效的数据库文件")
            token = uid()
            _prepare_restore(tmp_db, token)
            _install_restore(tmp_db, tmp_vault, token)
            _schedule_meta["conflicts"] = []
            _schedule_meta["issues"] = []
            _last_sync = None
            EPOCH = uuid.uuid4().hex
    with closing(sqlite3.connect(DB)) as db:
        cursor = db.execute("select coalesce(max(seq),0) from versions").fetchone()[0]
        history = [
            json.loads(s)
            for (s,) in db.execute("select doc from versions order by seq")
        ]
        state = read_state(db)
    return dict(
        ok=True,
        source=source,
        restored=True,
        cursor=cursor,
        epoch=EPOCH,
        reset=True,
        history=history,
        state=state,
        schedule=schedule_status(),
        **_backup_listing(),
    )


def delete_book(a):
    key = a.get("id", "")
    if not re.fullmatch(r"b[a-f0-9]{32}", key):
        raise ValueError("仅可删除导入的图书")
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("select stamp from books where id=?", (key,)).fetchone()
        if not row or not row[0] or row[0] != a.get("previous"):
            raise ValueError("图书已变更，请刷新后重试")
        docs = latest(db)
        layers = {k for k, d in docs.items() if d["kind"] == "layer" and d.get("scope") == key}
        removed = layers | {k for k, d in docs.items()
                            if d["kind"] == "note" and d.get("layer") in layers}
        updates = []
        if any(docs[k].get("locked") for k in layers):
            raise ValueError("请先解锁本书图层再删除")
        for k, doc in docs.items():
            if k in removed or doc["kind"] not in ("note", "concept"):
                continue
            links = doc.get("links") or []
            kept = [link for link in links if link.get("id") not in removed]
            if len(kept) != len(links):
                if docs.get(doc.get("layer"), {}).get("locked"):
                    raise ValueError("其他书籍的锁定图层关联了本书，请先解锁关联图层")
                updates.append(dict(doc, links=kept))
        try:
            snapshot = backup("before-delete-" + str(time.time_ns()))
        except (ValueError, OSError, sqlite3.Error) as e:
            _raise_recovery_error("delete_book", e)
        for doc in updates:
            add(db, doc)
        # Retain only the identities of previously exported notes, never their content.
        db.execute("create table if not exists detached_notes(id text primary key)")
        db.executemany("insert or ignore into detached_notes select id from files where id=?",
                       [(k,) for k in removed - layers])
        tables = {row[0] for row in db.execute("select name from sqlite_master where type='table'")}
        for table in ("files", "sync_context", "versions"):
            if table in tables:
                db.executemany(f"delete from {table} where id=?", [(k,) for k in removed])
        for table in ("chapters", "epub_images", "epub_originals", "pdf_chunks", "pdf_positions"):
            if table in tables:
                db.execute(f"delete from {table} where book=?", (key,))
        db.execute("delete from books where id=?", (key,))

        state = read_state(db)
        prefix = key + "_"

        def prune(values):
            for cid in list(values):
                if cid.startswith(prefix):
                    del values[cid]

        prune(state["progress"])
        for day in state["reading_log"].values():
            prune(day)
        state["favorites"] = [c for c in state["favorites"] if not c.startswith(prefix)]
        state["layer_orders"].pop(key, None)
        last = state["last_read"]
        last["byBook"].pop(key, None)
        if last["global"].startswith(prefix):
            last["global"] = ""
        for nodes in state["graph_layouts"].values():
            for node in removed.intersection(nodes):
                del nodes[node]
        for name, value in state.items():
            db.execute(
                "update app_state set val=?1,updated_at=?2 where key=?3 and val<>?1",
                (dump(value), int(time.time() * 1000), name),
            )
    return {"backup": snapshot}


def api(a):
    global EPOCH, _last_sync
    op = a["op"]
    if (a.get("epoch") and a["epoch"] != EPOCH and
            op in ("state_set", "save", "sync", "delete_book", "archive", "metadata",
                   "upgrade", "update", "import", "pdf_import", "pdf_position", "restore", "import_portable")):
        raise ValueError("书库已变更，请保留未提交的编辑并刷新页面")
    if op.startswith("pdf_"):
        with closing(sqlite3.connect(DB)) as db, db:
            return pdf_store.handle(db, a, add, backup)
    if op == "state_set":
        mode = a.get("mode")
        return state_set(a.get("patch"), "replace" if mode is None else mode)
    if op == "status":
        return {
            "schedule": schedule_status(),
            "conflicts": _schedule_meta["conflicts"],
            "issues": _schedule_meta["issues"],
            "at": _schedule_meta["lastSync"],
        }
    if op == "schedule":
        updates = {}
        if "enabled" in a:
            updates["enabled"] = bool(a["enabled"])
        if "backup" in a:
            updates["backup"] = bool(a["backup"])
        if "interval" in a:
            updates["interval"] = max(10, min(3600, int(a["interval"])))
        write_schedule(updates)
        if updates.get("backup"):
            try:
                run_scheduled_backup()
            except (OSError, ValueError, sqlite3.Error):
                pass
        return {"schedule": schedule_status()}
    if op == "delete_book":
        result = delete_book(a)
        EPOCH = uuid.uuid4().hex
        return result
    if op == "repo":
        return imports.stage_repo(a["url"])
    if op in ("import", "preview_epub", "upgrade", "update", "metadata", "archive"):
        with closing(sqlite3.connect(DB)) as db, db:
            return imports.save_book(db, a, add, backup)
    if op == "search":
        with closing(sqlite3.connect(DB)) as db:
            return library.query(ROOT, a, db)
    if op == "epub_image":
        with closing(sqlite3.connect(DB)) as db:
            row = db.execute("SELECT uri FROM epub_images WHERE book=? AND digest=?", (a["book"],a["digest"])).fetchone()
            return {"uri": row[0] if row else ""}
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
        try:
            p = config() / a["name"]
            if p.parent != config() or p.suffix.lower() != ".db" or not p.is_file():
                raise ValueError("无效备份")
            verify(p)
            if op == "restore":
                with tempfile.TemporaryDirectory(prefix="ism-restore-", dir=DATA) as tmp:
                    staged = Path(tmp) / "restore.db"
                    _copy_database(p, staged)
                    _prepare_restore(staged)
                    _install_restore(staged)
                _schedule_meta["conflicts"] = []
                _schedule_meta["issues"] = []
                _last_sync = None
                EPOCH = uuid.uuid4().hex
        except (ValueError, OSError, sqlite3.Error) as e:
            _raise_recovery_error(op, e)
    if op == "import_portable":
        try:
            name = a.get("name") or ""
            p = config() / name
            if p.parent != config() or p.suffix.lower() != ".zip" or not p.is_file():
                raise ValueError("无效迁移包")
            return import_portable_zip(p)
        except (ValueError, TypeError, KeyError, OSError, sqlite3.Error, zipfile.BadZipFile, zlib.error, EOFError) as e:
            _raise_recovery_error("import_portable", e)
    if op == "portable":
        try:
            name = "portable-" + str(time.time_ns())
            directory = config()
            _check_backup_dir(directory)
            directory.mkdir(parents=True, exist_ok=True)
            dst = directory / (name + ".zip")
            with tempfile.TemporaryDirectory(prefix="ism-export-", dir=directory) as tmp:
                snap = Path(tmp) / backup(name, directory=Path(tmp))
                if not a.get("includeOriginals"):
                    with closing(sqlite3.connect(snap)) as copy:
                        copy.execute("DROP TABLE IF EXISTS epub_originals")
                        copy.commit()
                        copy.execute("VACUUM")
                part = snap.with_suffix(".part")
                manifest = {
                    "format": "study-portable-2",
                    "source": "web",
                    "schema": schema,
                    "createdAt": int(time.time() * 1000),
                    "dbPath": "data/ismism.db",
                    "vaultPath": "vault",
                }
                with zipfile.ZipFile(part, "x", zipfile.ZIP_DEFLATED) as z:
                    z.writestr("manifest.json", dump(manifest))
                    z.write(snap, "data/ismism.db")
                    # Bundle only the Markdown parser and its license, even for system installs.
                    parser = Path(imports.mistune.__file__).parent
                    for module in parser.rglob("*.py"):
                        z.write(module, Path("app/python_lib/mistune") / module.relative_to(parser))
                    dist = parser.parent / ("mistune-" + imports.mistune.__version__ + ".dist-info")
                    for license_file in dist.glob("licenses/*"):
                        if license_file.is_file():
                            z.write(license_file, Path("app/python_lib") / license_file.relative_to(parser.parent))
                    for f in [
                        ROOT / "template.html",
                        ROOT / "启动阅读器.bat",
                        ROOT / "使用说明.md",
                        ROOT / "requirements.txt",
                        APP / "server.py",
                        APP / "library.py",
                        APP / "imports.py",
                        APP / "pdf_store.py",
                        *(APP / "public/pdfjs").rglob("*"),
                        *APP.glob("modules/*.js"),
                        *APP.glob("styles/*.css"),
                        APP / "reader.js",
                        APP / "reader.css",
                        *APP.glob("vendor/*"),
                        ROOT / "books/manifest.json",
                        *(ROOT / "books").glob("*.html"),
                    ]:
                        if f.is_file():
                            z.write(f, f.relative_to(ROOT))
                    for f in VAULT.rglob("*"):
                        if f.is_file() and under(f):
                            z.write(f, Path("vault") / f.relative_to(VAULT))
                with zipfile.ZipFile(part) as z:
                    data = [i for i in z.infolist() if i.filename == "data/ismism.db" or i.filename.startswith("vault/")]
                    if len(data) > PORTABLE_MAX_ENTRIES:
                        raise ValueError("迁移包数据条目超过上限，请先使用数据库备份")
                    size = sum(i.file_size for i in data)
                    if part.stat().st_size > PORTABLE_MAX_BYTES or size > PORTABLE_MAX_BYTES:
                        raise ValueError("迁移包或解压数据超过 512 MiB，请先使用数据库备份")
                    if z.testzip():
                        raise ValueError("压缩包校验失败")
                part.replace(dst)
            return {"path": str(dst), "name": dst.name, "manifest": manifest}
        except (ValueError, OSError, sqlite3.Error, zipfile.BadZipFile, zlib.error, EOFError) as e:
            _raise_recovery_error("portable", e)
    if op == "backup":
        try:
            backup("manual-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
        except (ValueError, OSError, sqlite3.Error) as e:
            _raise_recovery_error("backup", e)
    if op == "path":
        try:
            p = Path(a["path"])
            if not p.is_absolute():
                raise ValueError("请使用绝对路径")
            _check_backup_dir(p)
            backup("manual-" + str(time.time_ns()), directory=p)
            write(DATA / "backup-path.txt", str(p))
        except (ValueError, OSError, sqlite3.Error) as e:
            _raise_recovery_error("path", e)
    if op in ("list", "backup", "path", "verify"):
        return dict(schedule=schedule_status(), **_backup_listing(p if op == "verify" else None))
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
            sched = read_schedule()
            if a.get("automatic") and sched["restored"]:
                extra = dict(
                    changed=0,
                    issues=[],
                    conflicts=[],
                    paused=True,
                    schedule=schedule_status(),
                    at=_schedule_meta["lastSync"],
                )
            else:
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
                if not a.get("automatic") and sched["restored"]:
                    write_schedule({"restored": False})
                _schedule_meta["lastSync"] = int(time.time() * 1000)
                _schedule_meta["conflicts"] = extra["conflicts"]
                _schedule_meta["issues"] = extra["issues"]
                extra["schedule"] = schedule_status()
                extra["at"] = _schedule_meta["lastSync"]
        if op == "load":
            extra["schedule"] = schedule_status()
            extra["conflicts"] = _schedule_meta["conflicts"]
            extra["issues"] = _schedule_meta["issues"]
            extra["at"] = _schedule_meta["lastSync"]
        if op == "restore":
            extra["schedule"] = schedule_status()
        if op == "save" or op == "sync" and _last_sync is None and not extra.get("paused"):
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
            state=read_state(db),
            **extra,
        )


def page():
    with closing(sqlite3.connect(DB)) as db:
        books = list(library.library(ROOT)[0]) + imports.catalog(db)
    books_json = dump(books).replace("<", "\\u003c")
    return (
        """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>我的书房</title><link rel="stylesheet" href="/reader.css"></head><body><div id="shell"><aside id="rail" class="activityRail" aria-label="主导航"></aside><div class="appMain"><main></main></div></div><dialog id="dlg"><div class="flex heading"><input id="dlgInput" placeholder="搜索全书章节标题或编号"><b id="caption"></b><button class="push tool" aria-label="关闭" onclick="dlg.close()">×</button></div><div id="results"></div></dialog><script>
const books="""
        + books_json
        + """;
const $=s=>document.querySelector(s), main=$('main'), dlg=$('#dlg'), input=$('#dlgInput');
const chapters=books.flatMap((b,v)=>b.chapters.map((c,i)=>Object.assign(c,{v,i})));
const paths={star:'M6 3h12v18l-6-4-6 4Z',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',moon:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z',sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1'};
const icon=k=>`<svg class="glyph" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[k]}"/></svg>`;
const save=(k,v)=>localStorage.setItem(k,JSON.stringify(v)), get=k=>{try{return JSON.parse(localStorage.getItem(k))}catch{return null}};
let fav=get('favorites')||[], vol=get('volume')||0, current, mode;
function art(v){
 let lines='';
 for(let j=0;j<48;j++){
 const t=j/47;
 let d=[
 `M-10 ${186+88*t} Q45 ${113+150*t} 105 ${195+52*t} T225 ${148+120*t}`,
 `M${15+86*t} 270V204a${87-86*t} ${87-86*t} 0 0 1 ${174-172*t} 0V270`,
 `M100 ${112+t*1.4}a76 68 ${t*180} 1 0 .1 0`,
 `M-5 ${235+t*69}h37v-24h37v-24h37v-24h37v-24h37v-24h37`,
 `M-15 ${110+135*t} C65 ${136+175*t} 130 ${290-185*t} 225 ${183+80*t}`
 ][v];
 lines+=v===2?`<ellipse cx="104" cy="188" rx="76" ry="28" transform="rotate(${180*t} 104 188)"/>`:`<path d="${d}"/>`;
 }
 return `<svg viewBox="0 0 200 253" fill="none" stroke="currentColor" stroke-width=".65" opacity=".76">${v===0?'<circle cx="144" cy="136" r="23" fill="currentColor"/>':''}${lines}</svg>`;
}
function mark(c){return `<button type="button" title="${bookFor(c.id)?.pdf?'收藏本页':'收藏章节'}" aria-pressed="${fav.includes(c.id)}" class="tool ${fav.includes(c.id)?'active':''}" onclick="toggle(this,'${c.id}')">${icon('star')}</button>`}
function show(type){
 mode=type;if(input)input.hidden=type!=='search';if(input)input.value='';
 $('#caption').textContent=type==='marks'?'我的收藏':type==='toc'?books[vol].name+' · 目录':'';
 results();dlg.showModal();if(input&&!input.hidden)input.focus();
}
function results(){
 const q=(input?.value||'').trim().toLowerCase();
 const items=chapters.filter(c=>mode==='marks'?fav.includes(c.id):mode==='toc'?c.v===vol:(books[c.v].name+' '+c.title).toLowerCase().includes(q));
 $('#results').innerHTML=items.map(c=>`<a class="match" href="#${c.id}" onclick="dlg.close()"><small>${esc(books[c.v].label)} · ${esc(books[c.v].name)}</small><span>${esc(c.title)}</span></a>`).join('')||(mode==='marks'?'<p class="empty dim">还没有收藏，点击章节旁的书签即可添加。</p>':'<p class="empty dim">未找到匹配章节</p>');
 $('#results').scrollTop=0;
}
if(input)input.oninput=results;
</script><script src="/bundle.js"></script><script>boot()</script></body></html>"""
    ).encode()


class ReaderHTTPServer(ThreadingHTTPServer):
    request_queue_size = 48


# Only independent catalog and chapter reads may overlap writes.
write_lock = threading.RLock()

STYLES = [
    APP / "styles" / (name + ".css")
    for name in ("tokens", "base", "layout", "components", "pdf")
]

SCRIPTS = [APP / "vendor/markdown-it.min.js", APP / "reader.js"] + [
    APP / "modules" / (name + ".js")
    for name in (
        "epub",
        "pdf-text",
        "pdf",
        "pdf-view",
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
def asset_bytes(stamps, compressed, is_css=False):
    sep = b"\n" if is_css else b"\n;\n"
    data = sep.join(p.read_bytes() for p, _, _ in stamps)
    return gzip.compress(data, compresslevel=3) if compressed else data


class Handler(BaseHTTPRequestHandler):
    timeout = 12

    def asset(self, f, is_css=False):
        files = SCRIPTS if f is None else (f if isinstance(f, list) else [f])
        if not is_css and len(files) == 1 and files[0].suffix == ".css":
            is_css = True
        stamps = tuple(
            (p, info.st_mtime_ns, info.st_size) for p in files if p.is_file() and (info := p.stat())
        )
        compressed = "gzip" in self.headers.get("Accept-Encoding", "")
        etag = (
            '"' + hashlib.sha256(repr((stamps, compressed, is_css)).encode()).hexdigest() + '"'
        )
        cached = self.headers.get("If-None-Match") == etag
        body = b"" if cached else asset_bytes(stamps, compressed, is_css)
        self.send_response(304 if cached else 200)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "private, no-cache")
        self.send_header("Vary", "Accept-Encoding")
        if not cached:
            if compressed:
                self.send_header("Content-Encoding", "gzip")
            self.send_header(
                "Content-Type",
                ("text/css" if is_css else "application/javascript")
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
        if path.startswith("/pdfjs/"):
            root = (APP / "public/pdfjs").resolve()
            asset = (root / path[7:]).resolve()
            if not asset.is_relative_to(root) or not asset.is_file():
                return self.send_error(404)
            mime = {".js": "application/javascript", ".wasm": "application/wasm"}
            return self.send(asset.read_bytes(), mime.get(asset.suffix, "application/octet-stream"))
        if path == "/bundle.js":
            return self.asset(None)
        if path == "/":
            return self.send(page(), "text/html")
        if path == "/favicon.ico":
            return self.send(b"", "image/x-icon", 204)
        if path == "/health":
            return self.send(b"ismism-reader", "text/plain")
        if path == "/reader.css":
            return self.asset(STYLES, is_css=True)
        for f in [
            APP / "reader.js",
            *APP.glob("styles/*.css"),
            *APP.glob("vendor/*.js"),
            *APP.glob("modules/*.js"),
            *(ROOT / "books").glob("*.html"),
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
        if path == "/ismism-desktop-transfer/export.html":
            export_html = ROOT / "ismism-desktop-transfer" / "export.html"
            if export_html.is_file():
                return self.send(export_html.read_bytes(), "text/html")
        self.send_error(404)

    def do_POST(self):
        if (
            self.headers.get("Origin") != BASE
            or self.headers.get("Host") != HOST
        ):
            return self.send_error(403)
        if self.path == "/api/import-portable":
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype not in ("application/zip", "application/octet-stream"):
                return self.send_error(403)
            tmp_path = None
            try:
                length = int(self.headers.get("Content-Length") or "0")
                if not 0 < length <= PORTABLE_MAX_BYTES:
                    raise ValueError("迁移包大小无效或超过 512 MB 上限")
                tmp_path = DATA / ("upload-portable-" + uid() + ".zip")
                remaining = length
                with open(tmp_path, "wb") as out:
                    while remaining > 0:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise ValueError("上传中断，迁移包不完整")
                        out.write(chunk)
                        remaining -= len(chunk)
                with write_lock:
                    if self.headers.get("X-Study-Epoch", EPOCH) != EPOCH:
                        raise ValueError("书库已变更，请刷新页面后重新导入")
                    data = import_portable_zip(tmp_path)
                self.send(dump(data).encode())
            except (
                ValueError,
                TypeError,
                KeyError,
                OSError,
                sqlite3.Error,
                zipfile.BadZipFile,
                zlib.error,
                EOFError,
            ) as e:
                try:
                    _raise_recovery_error("import_portable", e)
                except Exception as wrapped:
                    self.send(dump({"error": str(wrapped)}).encode(), code=400)
            finally:
                if tmp_path and tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except OSError:
                        pass
            return
        if (
            self.path != "/api"
            or (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            != "application/json"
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
            if isinstance(data, bytes):
                return self.send(data, "application/octet-stream")
            self.send(dump(data).encode())
        except (
            ValueError,
            TypeError,
            KeyError,
            OSError,
            sqlite3.Error,
            zipfile.BadZipFile,
            zlib.error,
            EOFError,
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
        if PORT == 0:
            PORT = server.server_port
            HOST = f"127.0.0.1:{PORT}"
            BASE = "http://" + HOST
        init()
        if os.getenv("ISM_HOME") and os.getenv("ISM_PORT") == "0":
            print(BASE, flush=True)
        server.timeout = 2
        if not os.getenv("ISM_HOME"):
            threading.Thread(target=webbrowser.open, args=(BASE,), daemon=True).start()
        last = time.time()
        while True:
            server.handle_request()
            if time.time() - last > 1800:
                try:
                    with write_lock:
                        run_scheduled_backup()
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
