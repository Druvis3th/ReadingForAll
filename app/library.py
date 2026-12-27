"""In-memory chapter catalog. Rebuild when source file metadata changes."""

from functools import lru_cache
import re, html, json, sqlite3

SLUGS = ["realism", "metaphysics", "idealism", "praxis", "modernity"]


def library(root):
    files = [next((root / ("ismism-" + s)).glob("*.html")) for s in SLUGS]
    return parse(
        root, tuple((p, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
    )


@lru_cache(maxsize=1)
def parse(root, files):
    books = []
    bodies = {}
    texts = {}
    for i, (p, _, _) in enumerate(files):
        s = p.read_text("utf8")
        chapters = []
        for body in re.split(
            '(?=<section id="chap-)', s[: s.rindex("</section>") + 10]
        )[1:]:
            key, title = re.search(
                '<h1 id="([^"]+)" class="chapter-title">(.+?)</h1>', body
            ).groups()
            if key in bodies:
                raise ValueError("重复章节 " + key)
            bodies[key] = body
            texts[key] = html.unescape(re.sub("<[^>]+>", "", body))
            chapters.append(dict(id=key, title=title))
        if not chapters or len(chapters) != s.count('class="chapter-title"'):
            raise ValueError(p)
        books.append(
            dict(
                slug=SLUGS[i],
                file=p.relative_to(root).as_posix(),
                chapters=chapters,
                name=["实在论", "形而上学", "观念论", "实践", "现代性"][i],
                label="番外篇" if i == 4 else "第" + "一二三四"[i] + "卷",
            )
        )
    return books, bodies, texts


def query(root, request, db):
    books, _, texts = library(root)
    q = request["q"].strip()[:160]
    if not q:
        return dict(hits=[], total=0, counts={})
    pattern = re.compile(re.escape(q), re.I)
    offset = max(0, int(request.get("offset", 0)))
    # str.count/find avoid per-match objects for common Chinese terms.
    literal = all(c.lower() == c.upper() and ord(c) > 127 for c in q)
    permitted = set(request["ids"]) if request.get("ids") is not None else None
    hits = []
    total = 0
    counts = {}
    # Search needs book identity and ordering, not every chapter title or cover.
    # Old SQLite builds may not have the JSON extension.
    try:
        rows = db.execute("select id, json_extract(meta, '$.archived') from books order by rowid")
        extra = [dict(slug=key, archived=archived) for key, archived in rows]
    except sqlite3.OperationalError as e:
        if "no such function: json_extract" not in str(e):
            raise
        extra = [dict(slug=key, archived=json.loads(meta).get("archived"))
                 for key, meta in db.execute("select id,meta from books order by rowid")]
    for i, b in enumerate(books + extra):
        if b.get("archived"):
            continue
        if request.get("bookId") and request["bookId"] != b["slug"]:
            continue
        if request.get("books") is not None and b["slug"] not in request["books"]:
            continue
        if request.get("volume", "") not in ("", str(i)):
            continue
        if i < len(books):
            rows = ((c["id"], texts[c["id"]]) for c in b["chapters"])
        else:
            rows = db.execute(
                "select id,plain from chapters where book=? order by ord", (b["slug"],)
            )
        for key, s in rows:
            if permitted is not None and key not in permitted:
                continue
            if literal:
                count = s.count(q)
                if count and len(hits) < 60 and total + count > offset:
                    at = 0
                    for n in range(count):
                        if len(hits) >= 60:
                            break
                        pos = s.find(q, at)
                        at = pos + len(q)
                        if total + n >= offset:
                            hits.append(
                                dict(id=key, n=n, snippet=s[max(0, pos - 32) : at + 52])
                            )
            else:
                count = 0
                for n, m in enumerate(pattern.finditer(s)):
                    if offset <= total + n < offset + 60:
                        hits.append(
                            dict(
                                id=key,
                                n=n,
                                snippet=s[max(0, m.start() - 32) : m.end() + 52],
                            )
                        )
                    count += 1
            if count:
                total += count
                counts[i] = counts.get(i, 0) + count
    return dict(hits=hits, total=total, counts=counts)
