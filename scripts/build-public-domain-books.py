"""Fetch and normalize 5 undisputed public-domain Marxist/revolutionary Chinese classics
from zh.wikisource.org into books/*.html and books/manifest.json.

All original authors and Chinese translators included here died on or before 1946
(80+ years ago), placing every included work unambiguously in the public domain.
Run once when refreshing the corpus; normal builds and runtime remain 100% offline.
"""

from html.parser import HTMLParser
import hashlib
import html as html_lib
import json
import pathlib
import re
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
BOOKS_DIR = ROOT / "books"
HEADERS = {
    "User-Agent": "ReadingForAll/0.2.0 (https://github.com/Druvis3th/ReadingForAll; public-domain-corpus-builder)"
}

VOLUMES = [
    {
        "slug": "manifesto",
        "name": "共产党宣言（博古译本）",
        "label": "第一卷",
        "author": "马克思、恩格斯 著；博古 译",
        "deathYear": 1946,
        "publicDomainBasis": "原著作者马克思（1883）、恩格斯（1895）与译者博古（秦邦宪，1946）均逝世超过 80 年，按中国著作权法及国际通行期限均已进入公有领域",
        "mode": "split_manifesto",
        "pages": [
            {"page": "共產黨宣言 (博古)", "title": "共产党宣言（博古译本）"},
        ],
    },
    {
        "slug": "lidazhao",
        "name": "李大钊文选",
        "label": "第二卷",
        "author": "李大钊 著",
        "deathYear": 1927,
        "publicDomainBasis": "作者李大钊逝世于 1927 年（超过 95 年），所收 1916–1919 年发表之原文已进入国内外公有领域",
        "mode": "essays",
        "pages": [
            {"page": "青春 (李大釗)", "title": "青春"},
            {"page": "庶民的勝利", "title": "庶民的胜利"},
            {"page": "Bolshevism的勝利", "title": "Bolshevism 的胜利"},
            {"page": "我的馬克思主義觀", "title": "我的马克思主义观"},
            {"page": "再論問題與主義", "title": "再论问题与主义"},
        ],
    },
    {
        "slug": "fangzhimin",
        "name": "方志敏文选",
        "label": "第三卷",
        "author": "方志敏 著",
        "deathYear": 1935,
        "publicDomainBasis": "作者方志敏逝世于 1935 年（超过 90 年），所收狱中遗著正文已进入国内外公有领域",
        "mode": "essays",
        "pages": [
            {"page": "可愛的中國", "title": "可爱的中国"},
            {"page": "清貧", "title": "清贫"},
        ],
    },
    {
        "slug": "quqiubai",
        "name": "瞿秋白文选",
        "label": "第四卷",
        "author": "瞿秋白 著",
        "deathYear": 1935,
        "publicDomainBasis": "作者瞿秋白逝世于 1935 年（超过 90 年），所收 1923–1925 年发表之革命论著与译词已进入国内外公有领域",
        "mode": "essays",
        "pages": [
            {"page": "國際歌 (瞿秋白)", "title": "国际歌（中文译词）"},
            {"page": "帝國主義侵略中國之各種方式", "title": "帝国主义侵略中国之各种方式"},
            {"page": "中國資產階級的發展", "title": "中国资产阶级的发展"},
            {"page": "實驗主義與革命哲學", "title": "实验主义与革命哲学"},
            {"page": "中國國民革命與戴季陶主義", "title": "中国国民革命与戴季陶主义"},
        ],
    },
    {
        "slug": "pengpai",
        "name": "海丰农民运动报告",
        "label": "第五卷",
        "author": "彭湃 著",
        "deathYear": 1929,
        "publicDomainBasis": "作者彭湃逝世于 1929 年（超过 95 年），1926 年出版之《海丰农民运动报告》与书信已进入国内外公有领域",
        "sourceNote": "原版《海丰农民运动报告》（1926 年《农民运动丛书》第二种，维基文库 rev 14237985）第三章即从“（三）粮业维持会之压迫农民”起排，且原文扫描墨损字按维基文库底本保留为“□”。",
        "mode": "split_h2_plus_appendix",
        "pages": [
            {"page": "海豐農民運動報告", "title": "海丰农民运动报告"},
            {"page": "關於海豐農民運動的一封信", "title": "附录：关于海丰农民运动的一封信"},
        ],
    },
]

SKIP_CLASSES = {
    "ws-noexport",
    "ws-header",
    "headertemplate",
    "hatnote",
    "ambox",
    "mw-editsection",
    "pagenum",
    "ws-pagenum",
    "pagenum-inner",
    "prp-page-number",
    "printfooter",
    "licenseContainer",
    "licensecontainer",
    "toc",
    "mw-toc",
    "thumb",
    "magnify",
    "navbox",
    "catlinks",
    "sisterproject",
    "wst-nop",
    "__nop",
    "noprint",
    "header_notes",
    "gen_header_notes",
    "header-notes",
    "licensetpl",
    "licensetpl_wrapper",
    "layouttemplate",
    "ws-summary",
    "mbox-text",
}

SKIP_IDS = {"toc", "ws-header", "headerContainer", "catlinks", "ws-data", "header_notes"}

SKIP_TAGS = {"script", "style", "img", "figure", "noscript", "sup"}


def fetch_parse(title):
    url = "https://zh.wikisource.org/w/api.php?" + urllib.parse.urlencode(
        {
            "action": "parse",
            "format": "json",
            "page": title,
            "prop": "text|revid",
            "variant": "zh-hans",
            "disableeditsection": "1",
        }
    )
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
                if "error" in payload:
                    raise RuntimeError(f"Wikisource API error for {title}: {payload['error']}")
                return payload["parse"]
        except urllib.error.HTTPError as err:
            if err.code in (429, 503) and attempt < 4:
                time.sleep(3 * (attempt + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError, OSError):
            if attempt < 4:
                time.sleep(2 * (attempt + 1))
                continue
            raise


class WikisourceCleaner(HTMLParser):
    """Extract clean ordered blocks: (kind, text_or_html) where kind is h2/h3/h4/p/blockquote/li."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip_depth = 0
        self.blocks = []
        self.current_kind = None
        self.buf = []
        self.inline_stack = []
        self.in_table_depth = 0

    def _should_skip(self, tag, attrs):
        if tag in SKIP_TAGS:
            return True
        amap = dict(attrs)
        cls = set((amap.get("class") or "").split())
        if cls & SKIP_CLASSES:
            return True
        if amap.get("id") in SKIP_IDS:
            return True
        if any(k.startswith(("toc", "licensetpl")) for k in cls):
            return True
        if amap.get("role") == "navigation":
            return True
        style = (amap.get("style") or "").lower().replace(" ", "")
        if "display:none" in style:
            return True
        if tag == "table" and (
            "headertemplate" in cls
            or "ambox" in cls
            or "ws-header" in " ".join(cls).lower()
            or "license" in " ".join(cls).lower()
        ):
            return True
        return False

    def _flush(self):
        if not self.current_kind:
            return
        raw = "".join(self.buf)
        raw = raw.replace("\u200b", "").replace("\ufeff", "")
        raw = re.sub(r"[ \t\r\n]+", " ", raw).strip()
        # Drop empty blocks or bare punctuation/page-break leftovers
        plain = re.sub(r"<[^>]+>", "", raw).strip()
        if plain and plain not in ("目录", "目次", "[]", "·"):
            self.blocks.append((self.current_kind, raw))
        self.current_kind = None
        self.buf = []
        self.inline_stack = []

    def handle_starttag(self, tag, attrs):
        if self.skip_depth > 0:
            if tag not in ("br", "hr", "img", "meta", "link", "input"):
                self.skip_depth += 1
            return
        if self._should_skip(tag, attrs):
            if tag not in ("br", "hr", "img", "meta", "link", "input"):
                self.skip_depth = 1
            return
        if tag == "table":
            self.in_table_depth += 1
            return
        if tag in ("h1", "h2", "h3", "h4"):
            self._flush()
            self.current_kind = tag
        elif tag in ("p", "blockquote", "li", "dd", "dt"):
            if self.current_kind not in ("h1", "h2", "h3", "h4"):
                self._flush()
                self.current_kind = "blockquote" if tag == "blockquote" else "p"
        elif tag == "tr" and self.in_table_depth > 0:
            self._flush()
            self.current_kind = "p"
        elif tag in ("td", "th") and self.in_table_depth > 0:
            if self.buf:
                self.buf.append("　")
        elif tag == "br":
            if self.current_kind == "p":
                self._flush()
                self.current_kind = "p"
        elif tag in ("strong", "b", "em", "i", "small") and self.current_kind == "p":
            norm = {"b": "strong", "i": "em"}.get(tag, tag)
            self.buf.append(f"<{norm}>")
            self.inline_stack.append(norm)

    def handle_endtag(self, tag):
        if self.skip_depth > 0:
            self.skip_depth -= 1
            return
        if tag == "table":
            self._flush()
            self.in_table_depth = max(0, self.in_table_depth - 1)
            return
        if tag in ("h1", "h2", "h3", "h4", "p", "blockquote", "li", "dd", "dt", "tr"):
            while self.inline_stack:
                self.buf.append(f"</{self.inline_stack.pop()}>")
            self._flush()
        elif tag in ("strong", "b", "em", "i", "small"):
            norm = {"b": "strong", "i": "em"}.get(tag, tag)
            if self.inline_stack and self.inline_stack[-1] == norm:
                self.inline_stack.pop()
                self.buf.append(f"</{norm}>")

    def handle_data(self, data):
        if self.skip_depth > 0:
            return
        if not self.current_kind:
            if data.strip() and self.in_table_depth == 0:
                self.current_kind = "p"
            else:
                return
        self.buf.append(html_lib.escape(data, quote=False))


def extract_blocks(raw_html):
    parser = WikisourceCleaner()
    parser.feed(raw_html)
    parser.close()
    parser._flush()
    cleaned = []
    for kind, content in parser.blocks:
        plain = re.sub(r"<[^>]+>", "", content).strip()
        if not plain:
            continue
        if plain.startswith(
            (
                "本作品在全世界都属于公有领域",
                "本作品在美国",
                "此页面",
                "更多资料：",
                "本作品收录于",
                "姊妹计划",
                "维基百科条目",
                "本书依照1949年",
                "《农民运动丛书》第二种",
            )
        ):
            continue
        if "姊妹计划:" in plain or "姊妹计划：" in plain or "底本见 原書掃描" in plain or "底本见 原书扫描" in plain or "逐页校对见" in plain:
            continue
        if "公有领域" in plain and ("版权" in plain or "著作权" in plain) and len(plain) < 260:
            continue
        low_plain = plain.lower()
        if "public domain" in low_plain or "falsefalse" in low_plain:
            continue
        if plain in ("原文", "译文", "曲谱") and kind == "p":
            continue
        if re.fullmatch(r"\d+(\.\d+)?\s+\S.{0,30}", plain) and kind == "p":
            # Drop leftover MediaWiki TOC line items (e.g. "1 上（一）", "2 中国的资产阶级与辛亥革命")
            continue
        cleaned.append((kind, content))
    return cleaned


def render_blocks_html(blocks):
    out = []
    for kind, content in blocks:
        plain = re.sub(r"<[^>]+>", "", content).strip()
        if not plain:
            continue
        if kind in ("h1", "h2"):
            out.append(f"<h2>{plain}</h2>")
        elif kind in ("h3", "h4"):
            out.append(f"<h3>{plain}</h3>")
        elif kind == "blockquote":
            out.append(f"<blockquote><p>{content}</p></blockquote>")
        else:
            out.append(f'<p class="body-p">{content}</p>')
    return "\n".join(out)


def split_by_heading(blocks, split_tags, fallback_title, rename_headings=None):
    rename_headings = rename_headings or {}
    chapters = []
    current_title = None
    current_blocks = []

    def flush():
        if current_title and current_blocks:
            body_html = render_blocks_html(current_blocks)
            if body_html.strip():
                chapters.append((current_title, body_html))

    for kind, content in blocks:
        plain = re.sub(r"<[^>]+>", "", content).strip()
        if kind in split_tags:
            if plain in rename_headings:
                flush()
                current_title = rename_headings[plain]
                current_blocks = []
                continue
            if plain in ("目录", "目次", "序言"):
                continue
            flush()
            current_title = plain
            current_blocks = []
        else:
            if current_title is None:
                if fallback_title is None:
                    continue
                if kind in ("h1", "h2", "h3", "h4") and len(plain) < 60:
                    continue
                current_title = fallback_title
            current_blocks.append((kind, content))
    flush()
    return chapters


def build_volume_html(vol, chapters):
    sections = []
    for idx, (title, body_html) in enumerate(chapters, start=1):
        cid = f"chap-{vol['slug']}-{idx:02d}"
        safe_title = html_lib.escape(title, quote=False)
        sections.append(
            f'<section id="{cid}">\n'
            f'<h1 id="{cid}" class="chapter-title">{safe_title}</h1>\n'
            f"{body_html}\n"
            f"</section>"
        )
    source_note = "; ".join(f"{s['title']} (rev {s['revid']})" for s in vol["sources"])
    return (
        "<!doctype html>\n"
        '<html lang="zh-CN">\n'
        "<head>\n"
        '<meta charset="utf-8">\n'
        f"<title>{html_lib.escape(vol['name'], quote=False)}</title>\n"
        f"<!-- Public Domain | {html_lib.escape(vol['author'], quote=False)} | {html_lib.escape(source_note, quote=False)} -->\n"
        "</head>\n"
        "<body>\n"
        + "\n\n".join(sections)
        + "\n</body>\n</html>\n"
    )


def main():
    BOOKS_DIR.mkdir(parents=True, exist_ok=True)
    manifest_books = []
    seen_chapter_ids = set()

    for vol_spec in VOLUMES:
        sources = []
        chapters = []
        mode = vol_spec["mode"]

        for p_idx, page_info in enumerate(vol_spec["pages"]):
            page_name = page_info["page"]
            print(f"Fetching [{vol_spec['slug']}] {page_name} ...")
            parsed = fetch_parse(page_name)
            revid = parsed["revid"]
            page_url = "https://zh.wikisource.org/wiki/" + urllib.parse.quote(page_name.replace(" ", "_"))
            sources.append({"title": page_name, "url": page_url, "revid": revid})

            blocks = extract_blocks(parsed["text"]["*"])
            if mode == "split_manifesto":
                chapters.extend(
                    split_by_heading(
                        blocks,
                        {"h2", "h3"},
                        None,
                        rename_headings={"共产党宣言": "共产党宣言（引论）", "共產黨宣言": "共产党宣言（引论）"},
                    )
                )
            elif mode == "split_h2_plus_appendix" and p_idx == 0:
                chapters.extend(split_by_heading(blocks, {"h2"}, None))
            else:
                body_html = render_blocks_html(blocks)
                if not body_html.strip():
                    raise RuntimeError(f"Empty cleaned body for {page_name}")
                chapters.append((page_info["title"], body_html))
            time.sleep(1.6)

        if len(chapters) < 2:
            raise RuntimeError(f"Volume {vol_spec['slug']} produced fewer than 2 chapters: {len(chapters)}")

        vol_record = {
            "slug": vol_spec["slug"],
            "file": f"books/{vol_spec['slug']}.html",
            "name": vol_spec["name"],
            "label": vol_spec["label"],
            "author": vol_spec["author"],
            "deathYear": vol_spec["deathYear"],
            "publicDomainBasis": vol_spec["publicDomainBasis"],
            **({"sourceNote": vol_spec["sourceNote"]} if vol_spec.get("sourceNote") else {}),
            "sources": sources,
            "chaptersCount": len(chapters),
        }
        doc_html = build_volume_html(vol_record, chapters)

        # Strict sanity assertions on produced HTML
        body_part = doc_html.split("<body>", 1)[1]
        assert "<script" not in doc_html.lower(), f"<script found in {vol_spec['slug']}"
        assert "<img" not in doc_html.lower(), f"<img found in {vol_spec['slug']}"
        assert "<a " not in doc_html.lower(), f"<a found in {vol_spec['slug']}"
        assert "[编辑]" not in doc_html, f"[编辑] found in {vol_spec['slug']}"
        assert "public domain" not in body_part.lower(), f"Public domain boilerplate leaked in {vol_spec['slug']}"
        assert "falsefalse" not in body_part.lower(), f"falsefalse boilerplate leaked in {vol_spec['slug']}"
        for bad_lbl in ("<p class=\"body-p\">原文</p>", "<p class=\"body-p\">译文</p>", "<p class=\"body-p\">曲谱</p>"):
            assert bad_lbl not in body_part, f"Stray label {bad_lbl} in {vol_spec['slug']}"
        found_ids = re.findall(r'<h1 id="([^"]+)" class="chapter-title">', doc_html)
        assert len(found_ids) == len(chapters), f"Chapter count mismatch in {vol_spec['slug']}"
        for cid in found_ids:
            assert cid not in seen_chapter_ids, f"Duplicate chapter ID {cid}"
            seen_chapter_ids.add(cid)

        out_path = ROOT / vol_record["file"]
        out_bytes = doc_html.encode("utf-8")
        out_path.write_bytes(out_bytes)
        vol_record["htmlSha256"] = hashlib.sha256(out_bytes).hexdigest().upper()
        manifest_books.append(vol_record)
        print(
            f"  -> {vol_record['file']}: {len(chapters)} chapters, {len(out_bytes)} bytes, sha256={vol_record['htmlSha256'][:12]}"
        )

    manifest = {
        "schema": 1,
        "series": "红色经典",
        "category": "马克思主义与革命文献",
        "defaultScope": "ismism",
        "legacySeriesAliases": ["ismism", "红色经典", "主义主义"],
        "books": manifest_books,
    }
    manifest_path = BOOKS_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total_chapters = sum(b["chaptersCount"] for b in manifest_books)
    print(f"Done: {len(manifest_books)} volumes, {total_chapters} chapters written to {manifest_path}")


if __name__ == "__main__":
    main()
