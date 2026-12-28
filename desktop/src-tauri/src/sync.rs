use crate::store::{self, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

pub fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn field<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn safe(s: &str) -> String {
    let t = s
        .chars()
        .map(|c| {
            if c.is_control() || "\\/:*?\"<>|[]#^".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    let out = t
        .trim_matches([' ', '.'])
        .chars()
        .take(56)
        .collect::<String>();
    if out.is_empty() {
        "未命名".into()
    } else {
        out
    }
}
fn read(p: &Path) -> Result<String> {
    Ok(fs::read_to_string(p)?
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n"))
}
fn checked(root: &Path, p: &Path) -> Result<()> {
    let rel = p.strip_prefix(root)?;
    let mut current = root.to_path_buf();
    for part in rel.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return Err("非法文件名".into());
        }
        current.push(part);
        if current.exists() && !current.canonicalize()?.starts_with(root.canonicalize()?) {
            return Err("知识库路径越界".into());
        }
    }
    Ok(())
}
fn write(root: &Path, p: &Path, old: Option<&str>, body: &str) -> Result<()> {
    checked(root, p)?;
    fs::create_dir_all(p.parent().ok_or("缺少目录")?)?;
    let tmp = p.with_extension(format!("{}.tmp", store::key()));
    fs::write(&tmp, body)?;
    if old.map(str::to_owned) != if p.exists() { Some(read(p)?) } else { None } {
        fs::remove_file(tmp)?;
        return Err("同步期间文件发生变化，请重试".into());
    }
    fs::rename(tmp, p)?;
    Ok(())
}
fn collect(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    for item in fs::read_dir(dir)? {
        let e = item?;
        if e.file_name().to_string_lossy().starts_with('.')
            || e.metadata()?.file_attributes() & 0x400 != 0
        {
            continue;
        }
        if e.file_type()?.is_dir() {
            collect(&e.path(), out)?
        } else if e
            .path()
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("md"))
        {
            out.push(e.path())
        }
    }
    Ok(())
}

const DIV: &str = "\n\n<!-- ism-context -->";
/// Old desktop builds linked chapters to a dead local web port. Only used to
/// recognise previously generated context when upgrading very old vaults.
const LEGACY_BASE: &str = "http://127.0.0.1:8765/#";
const CONTEXT_TABLE: &str =
    "create table if not exists sync_context(id text primary key, hash text not null)";

// ---------------------------------------------------------------------------
// Frontmatter parsing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct FrontBlock {
    frontmatter: String,
    id: Option<String>,
    /// `Some(None)` = key present but empty (explicit -> invalid route);
    /// `Some(Some(v))` = key present with scalar value.
    book: Option<Option<String>>,
    layer: Option<Option<String>>,
}

#[derive(Debug, Clone)]
struct ParsedDoc {
    id: String,
    title: String,
    text: String,
    frontmatter: String,
}

#[derive(Debug, Clone)]
struct ExternalDoc {
    frontmatter: String,
    book: Option<Option<String>>,
    layer: Option<Option<String>>,
    body: String,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
}

/// Split `---\n...\n---\n` frontmatter from the rest of the Markdown. Both the
/// legacy single-line block and multi-line YAML blocks use the same delimiters.
fn split_frontmatter(s: &str) -> Option<(&str, &str)> {
    let rest = s.strip_prefix("---\n")?;
    let bytes = rest.as_bytes();
    let mut start = 0usize;
    while start <= bytes.len() {
        let nl = rest[start..].find('\n').map(|i| start + i);
        let line = match nl {
            Some(i) => &rest[start..i],
            None => &rest[start..],
        };
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line == "---" {
            let inside = &rest[..start];
            let after = match nl {
                Some(i) => &rest[i + 1..],
                None => "",
            };
            return Some((inside, after));
        }
        match nl {
            Some(i) => start = i + 1,
            None => break,
        }
    }
    None
}

fn route_scalar(raw: &str) -> Option<String> {
    // Strip a YAML inline comment (` #`) only when it is outside a quoted
    // scalar. Work on chars so multi-byte (Chinese) values are safe.
    let chars: Vec<char> = raw.chars().collect();
    let mut quote: Option<char> = None;
    let mut cut = chars.len();
    for (i, &c) in chars.iter().enumerate() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
            }
            None => {
                if c == '"' || c == '\'' {
                    quote = Some(c);
                } else if c == '#' && (i == 0 || chars[i - 1].is_whitespace()) {
                    cut = i;
                    break;
                }
            }
        }
    }
    let cleaned: String = chars[..cut].iter().collect();
    let s = cleaned.trim();
    if s.is_empty() {
        return None;
    }
    let unquoted = if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    };
    let out = unquoted.trim();
    if out.is_empty() {
        None
    } else {
        Some(out.to_string())
    }
}

/// Returns `Some(value)` when `line` is a top-level `key:` entry. The value is
/// `None` for an empty scalar (still explicit for route validation).
fn top_scalar(line: &str, key: &str) -> Option<Option<String>> {
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    let rest = line.strip_prefix(key)?;
    let rest = rest.trim_start_matches([' ', '\t']);
    let value = rest.strip_prefix(':')?;
    Some(route_scalar(value))
}

fn parse_front_block(inside: &str) -> FrontBlock {
    let trimmed = inside.strip_suffix('\n').unwrap_or(inside);
    let mut block = FrontBlock::default();
    if trimmed.is_empty() {
        return block;
    }
    let mut kept: Vec<&str> = Vec::new();
    for raw_line in trimmed.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(value) = top_scalar(line, "ism-id") {
            if block.id.is_none() {
                block.id = value.filter(|v| valid_id(v));
            }
            continue;
        }
        if let Some(value) = top_scalar(line, "book") {
            if block.book.is_none() {
                block.book = Some(value);
            }
            continue;
        }
        if let Some(value) = top_scalar(line, "layer") {
            if block.layer.is_none() {
                block.layer = Some(value);
            }
            continue;
        }
        kept.push(line);
    }
    let joined = kept.join("\n");
    block.frontmatter = joined.trim_matches('\n').to_string();
    block
}

fn decode(s: &str) -> Option<ParsedDoc> {
    let (inside, after) = split_frontmatter(s)?;
    let block = parse_front_block(inside);
    let id = block.id?;
    let after = after.strip_prefix("# ")?;
    let (title, rest) = after.split_once("\n\n")?;
    let (text, _) = rest.split_once(DIV)?;
    Some(ParsedDoc {
        id,
        title: title.to_string(),
        text: text.to_string(),
        frontmatter: block.frontmatter,
    })
}

fn parse_external(s: &str) -> ExternalDoc {
    match split_frontmatter(s) {
        Some((inside, after)) => {
            let block = parse_front_block(inside);
            ExternalDoc {
                frontmatter: block.frontmatter,
                book: block.book,
                layer: block.layer,
                body: after.trim_start_matches('\n').to_string(),
            }
        }
        None => ExternalDoc {
            frontmatter: String::new(),
            book: None,
            layer: None,
            body: s.to_string(),
        },
    }
}

// ---------------------------------------------------------------------------
// Vault paths, references and context
// ---------------------------------------------------------------------------

fn default_path(x: &V) -> PathBuf {
    let title = safe(field(x, "title"));
    if x["kind"] == "concept" {
        PathBuf::from("03-概念词典").join(format!("{title}.md"))
    } else {
        PathBuf::from("02-阅读笔记").join(format!("{title}-{:.8}.md", field(x, "id")))
    }
}
fn reference(path: &Path, x: &V) -> String {
    format!(
        "[[{}|{}]]",
        path.with_extension("").to_string_lossy().replace('\\', "/"),
        field(x, "title")
    )
}

fn scope_of(v: &V) -> &str {
    v["scope"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("ismism")
}

#[derive(Clone, Copy, PartialEq)]
enum CtxMode {
    /// Current format: protocol-aware chapter reference, deduped forward links
    /// and backlinks.
    New,
    /// Current chapter-reference format with forward links only (used as a
    /// previous-generation fallback for old databases without sync_context).
    Forward,
    /// Exact pre-protocol desktop format: `127.0.0.1:8765` chapter link, raw
    /// forward links and no backlinks.
    Legacy,
}

struct Env<'a> {
    docs: &'a HashMap<String, V>,
    paths: &'a HashMap<String, PathBuf>,
    protocol: bool,
    book_titles: &'a HashMap<String, String>,
}

impl Env<'_> {
    fn path_of(&self, id: &str) -> PathBuf {
        self.paths
            .get(id)
            .cloned()
            .unwrap_or_else(|| default_path(&self.docs[id]))
    }
    fn book_name(&self, x: &V) -> String {
        let direct = field(x, "book").trim();
        if !direct.is_empty() {
            return direct.to_string();
        }
        let scope = x["layer"]
            .as_str()
            .and_then(|id| self.docs.get(id))
            .map(scope_of)
            .unwrap_or("ismism");
        if let Some(t) = self.book_titles.get(scope).filter(|t| !t.is_empty()) {
            return t.clone();
        }
        if scope == "ismism" {
            "红色经典".into()
        } else if !scope.is_empty() {
            scope.into()
        } else {
            "未命名图书".into()
        }
    }
    fn chapter_title(x: &V, fallback_reading: bool) -> String {
        match x["chapterTitle"].as_str().filter(|t| !t.is_empty()) {
            Some(t) => t.to_string(),
            None if fallback_reading => "阅读".into(),
            None => String::new(),
        }
    }
    fn ctx(&self, x: &V, mode: CtxMode) -> String {
        let mut s = String::new();
        if mode == CtxMode::Legacy {
            if let Some(q) = x["quote"].as_str() {
                s += &format!("> {}\n\n", q.replace('\n', "\n> "));
            }
            if let Some(ch) = x["chapter"].as_str() {
                s += &format!(
                    "[{}]({LEGACY_BASE}{ch})\n\n",
                    field(x, "chapterTitle")
                );
            }
            for l in x["links"].as_array().into_iter().flatten() {
                let k = field(l, "id");
                if let Some(y) = self.docs.get(k).filter(|v| v["deleted"] != true) {
                    s += &format!(
                        "{} {}\n\n",
                        field(l, "type"),
                        reference(&self.path_of(k), y)
                    )
                }
            }
            return s;
        }
        // New / Forward: align with the Python web encoder (truthy quote/chapter).
        if let Some(q) = x["quote"].as_str().filter(|q| !q.is_empty()) {
            s += &format!("> {}\n\n", q.replace('\n', "\n> "));
        }
        if let Some(ch) = x["chapter"].as_str().filter(|c| !c.is_empty()) {
            let title = Self::chapter_title(x, true);
            if self.protocol && (x["pdfBoxes"].is_array() || x["pdfRect"].is_array()) {
                let label = title.replace('[', "［").replace(']', "］").replace('\n', " ");
                s += &format!("[{label}](studyreader://note/{})\n\n", field(x, "id"));
            } else if self.protocol {
                s += &format!("[{title}](studyreader://open/{ch})\n\n");
            } else {
                s += &format!("原文出处：{} · {title}（{ch}）\n\n", self.book_name(x));
            }
        }
        let mut seen = HashSet::new();
        for l in x["links"].as_array().into_iter().flatten() {
            let k = field(l, "id");
            if k.is_empty() {
                continue;
            }
            let ty = field(l, "type");
            if !seen.insert((ty.to_string(), k.to_string())) {
                continue;
            }
            if let Some(y) = self.docs.get(k).filter(|v| v["deleted"] != true) {
                s += &format!(
                    "{} {}\n\n",
                    ty,
                    reference(&self.path_of(k), y)
                );
            }
        }
        if mode == CtxMode::New {
            let target = field(x, "id");
            // (created, source id, link type) in stable order; sources are all
            // non-deleted notes/concepts with a link pointing at this record.
            let mut rows: Vec<(u64, String, String)> = Vec::new();
            let mut seen_back = HashSet::new();
            for (sid, y) in self.docs {
                if !matches!(field(y, "kind"), "note" | "concept") || y["deleted"] == true {
                    continue;
                }
                for l in y["links"].as_array().into_iter().flatten() {
                    if field(l, "id") != target {
                        continue;
                    }
                    let ty = field(l, "type").to_string();
                    if !seen_back.insert((ty.clone(), sid.clone())) {
                        continue;
                    }
                    rows.push((y["created"].as_u64().unwrap_or(0), sid.clone(), ty));
                }
            }
            rows.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
            for (_, sid, ty) in rows {
                if let Some(y) = self.docs.get(&sid) {
                    s += &format!(
                        "被引用（{ty}） {}\n\n",
                        reference(&self.path_of(&sid), y)
                    );
                }
            }
        }
        s
    }
}

fn encode(x: &V, env: &Env) -> String {
    let mut s = format!("---\nism-id: {}\n", field(x, "id"));
    let fm = x["frontmatter"]
        .as_str()
        .unwrap_or("")
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let fm = fm.trim_matches('\n');
    if !fm.is_empty() {
        s += fm;
        s += "\n";
    }
    s += "---\n# ";
    s += &field(x, "title").replace(['\r', '\n'], " ");
    s += "\n\n";
    s += field(x, "text");
    s += DIV;
    s += "\n";
    s += &env.ctx(x, CtxMode::New);
    s
}

fn context_of(s: &str) -> &str {
    s.split_once(DIV).map(|(_, tail)| tail).unwrap_or("").trim()
}

fn without_backlinks(s: &str) -> String {
    s.lines()
        .filter(|l| !l.trim_start().starts_with("被引用（"))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

// ---------------------------------------------------------------------------
// External Markdown routing: book/layer resolution
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct BookEntry {
    slug: String,
    name: String,
    scope: String,
    series: String,
}

fn book_catalog(db: &Connection) -> Vec<BookEntry> {
    let mut out = Vec::new();
    for b in crate::catalog::base_books() {
        let slug = b["slug"].as_str().unwrap_or("").to_string();
        let name = b["name"].as_str().unwrap_or("").to_string();
        if slug.is_empty() && name.is_empty() {
            continue;
        }
        out.push(BookEntry {
            slug,
            name,
            scope: "ismism".into(),
            series: b["series"].as_str().unwrap_or("").to_string(),
        });
    }
    if let Ok(mut st) = db.prepare("select id,meta from books") {
        if let Ok(mut rows) = st.query([]) {
            while let Ok(Some(row)) = rows.next() {
                let id: String = row.get(0).unwrap_or_default();
                let meta: V = row
                    .get::<_, String>(1)
                    .ok()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or(V::Null);
                let name = meta["name"].as_str().unwrap_or("").to_string();
                if id.is_empty() && name.is_empty() {
                    continue;
                }
                out.push(BookEntry {
                    slug: id.clone(),
                    name,
                    scope: id,
                    series: meta["series"].as_str().unwrap_or("").to_string(),
                });
            }
        }
    }
    out
}

fn book_titles(catalog: &[BookEntry]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for b in catalog {
        let title = if b.scope == "ismism" {
            if !b.series.is_empty() {
                b.series.clone()
            } else if !b.name.is_empty() {
                b.name.clone()
            } else {
                "红色经典".into()
            }
        } else {
            b.name.clone()
        };
        if !title.is_empty() {
            out.entry(b.scope.clone()).or_insert(title);
        }
    }
    out
}

/// Resolve `book:` (name or slug, plus `ismism` / built-in series / legacy `主义主义` aliases) to a
/// layer scope. Multiple different scopes => ambiguous; unknown => error.
fn resolve_book(catalog: &[BookEntry], spec: &str) -> std::result::Result<String, String> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err("书名为空".into());
    }
    let mut scopes: Vec<String> = Vec::new();
    for b in catalog {
        if b.slug == spec || b.name == spec || (b.scope == "ismism" && !b.series.is_empty() && b.series == spec) {
            scopes.push(b.scope.clone());
        }
    }
    if spec == "ismism" || spec == "红色经典" || spec == "主义主义" {
        scopes.push("ismism".into());
    }
    scopes.sort();
    scopes.dedup();
    match scopes.len() {
        0 => Err(format!("图书不存在：{spec}")),
        1 => Ok(scopes.remove(0)),
        _ => Err(format!("图书存在歧义：{spec}")),
    }
}

fn layer_sort_key(v: &V) -> (i64, u64, String) {
    (
        v["order"].as_i64().unwrap_or(0),
        v["created"].as_u64().unwrap_or(0),
        field(v, "id").to_string(),
    )
}

fn first_writable_layer(docs: &HashMap<String, V>, scope: Option<&str>) -> Option<String> {
    let mut list: Vec<&V> = docs
        .values()
        .filter(|v| {
            v["kind"] == "layer"
                && v["deleted"] != true
                && v["locked"] != true
                && v["visible"] != false
                && scope.map_or(true, |s| scope_of(v) == s)
        })
        .collect();
    list.sort_by_key(|v| layer_sort_key(v));
    list.first().map(|v| field(v, "id").to_string())
}

fn validate_target_layer(l: &V, spec: &str) -> std::result::Result<String, String> {
    if l["deleted"] == true {
        return Err(format!("图层已删除：{spec}"));
    }
    if l["locked"] == true {
        return Err(format!("图层已锁定：{spec}"));
    }
    Ok(field(l, "id").to_string())
}

/// Explicit `layer:` resolution: id first, then title (restricted to the book
/// scope when `book:` was also supplied). Ambiguity counts every candidate,
/// including deleted/locked ones.
fn resolve_layer(
    docs: &HashMap<String, V>,
    scope: Option<&str>,
    spec: &str,
) -> std::result::Result<String, String> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err("图层名为空".into());
    }
    let pool: Vec<&V> = docs
        .values()
        .filter(|v| v["kind"] == "layer" && scope.map_or(true, |s| scope_of(v) == s))
        .collect();
    if let Some(l) = pool.iter().find(|v| field(v, "id") == spec) {
        return validate_target_layer(l, spec);
    }
    let matches: Vec<&&V> = pool
        .iter()
        .filter(|v| field(v, "title") == spec)
        .collect();
    match matches.len() {
        0 => Err(format!("图层不存在：{spec}")),
        1 => validate_target_layer(matches[0], spec),
        _ => Err(format!("图层存在歧义：{spec}")),
    }
}

fn route_layer(
    docs: &HashMap<String, V>,
    catalog: &[BookEntry],
    book: &Option<Option<String>>,
    layer: &Option<Option<String>>,
) -> std::result::Result<String, String> {
    match (book, layer) {
        (Some(b), l) => {
            let bspec = b.clone().unwrap_or_default();
            if bspec.trim().is_empty() {
                return Err("书名为空".into());
            }
            let scope = resolve_book(catalog, &bspec)?;
            match l {
                Some(lv) => {
                    let lspec = lv.clone().unwrap_or_default();
                    resolve_layer(docs, Some(&scope), &lspec)
                }
                None => first_writable_layer(docs, Some(&scope))
                    .ok_or_else(|| format!("图书没有可写图层：{bspec}")),
            }
        }
        (None, Some(lv)) => {
            let lspec = lv.clone().unwrap_or_default();
            resolve_layer(docs, None, &lspec)
        }
        (None, None) => {
            if let Some(id) = first_writable_layer(docs, Some("ismism")) {
                Ok(id)
            } else {
                first_writable_layer(docs, None).ok_or_else(|| "没有可写图层".into())
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Tags: `(?:^|\s)#([\p{L}\p{N}_/-]+)` — no spaces inside a tag body.
// ---------------------------------------------------------------------------

pub fn extract_tags(text: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let mut prev_ws = true;
    let mut iter = text.chars().peekable();
    while let Some(c) = iter.next() {
        if c == '#' && prev_ws {
            let mut body = String::new();
            while let Some(&n) = iter.peek() {
                if n.is_alphanumeric() || n == '_' || n == '/' || n == '-' {
                    body.push(n);
                    iter.next();
                } else {
                    break;
                }
            }
            if !body.is_empty() {
                tags.push(body);
            }
            prev_ws = false;
            continue;
        }
        prev_ws = c.is_whitespace();
    }
    tags
}

// ---------------------------------------------------------------------------
// Sync engine
// ---------------------------------------------------------------------------

fn track(db: &Connection, k: &str, path: &Path, body: &str, x: &V) -> Result<()> {
    db.execute(
        "insert or replace into files(id,path,hash,rev) values(?1,?2,?3,?4)",
        params![k, path.to_string_lossy(), hash(body), x["rev"].as_i64()],
    )?;
    Ok(())
}

fn set_context(db: &Connection, id: &str, body: &str) -> Result<()> {
    db.execute(
        "insert or replace into sync_context(id,hash) values(?1,?2)",
        params![id, hash(context_of(body))],
    )?;
    Ok(())
}

pub fn run(db: &mut Connection, root: &Path, decision: &V, protocol_enabled: bool) -> Result<V> {
    fs::create_dir_all(root)?;
    db.execute_batch(CONTEXT_TABLE)?;
    db.execute_batch("create table if not exists detached_notes(id text primary key)")?;
    let mut paths = HashMap::<String, PathBuf>::new();
    let mut files = vec![];
    collect(root, &mut files)?;
    files.sort();
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut docs = store::latest(&tx)?;
    let tracked = tx
        .prepare("select id,path,hash,rev from files")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (
                    PathBuf::from(r.get::<_, String>(1)?),
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ),
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let generated = tx
        .prepare("select path,hash from generated")?
        .query_map([], |r| {
            Ok((
                PathBuf::from(r.get::<_, String>(0)?),
                r.get::<_, String>(1)?,
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let context_hashes = tx
        .prepare("select id,hash from sync_context")?
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let catalog = book_catalog(&tx);
    let titles = book_titles(&catalog);
    let mut issues = vec![];
    let mut conflicts = vec![];
    let mut duplicates = HashSet::new();
    let mut changed = 0;
    let mut scanned = HashMap::new();
    let mut names = vec![];

    // Pass 1: existing notes/concepts and brand-new external Markdown.
    for p in files {
        let rel = p.strip_prefix(root)?.to_path_buf();
        if generated.contains_key(&rel) {
            continue;
        }
        let s = read(&p)?;
        if let Some(d) = decode(&s) {
            if !docs.contains_key(&d.id) {
                if tx.query_row("select exists(select 1 from detached_notes where id=?)",
                                [&d.id], |row| row.get::<_, bool>(0))? {
                    continue;
                }
                issues.push(format!("未知笔记，保留 {}", rel.display()));
                continue;
            }
            if paths.insert(d.id.clone(), rel.clone()).is_some() {
                duplicates.insert(d.id.clone());
                issues.push(format!("重复 ID，跳过 {}", rel.display()));
            }
            scanned.insert(d.id, s);
            continue;
        }
        if s.contains("ism-id:") || tracked.values().any(|(path, _, _)| *path == rel) {
            issues.push(format!("格式异常，已保留 {}", rel.display()));
            continue;
        }
        let concept = rel.starts_with("03-概念词典");
        if !concept && !rel.starts_with("02-阅读笔记") && p.parent() != Some(root) {
            continue;
        }
        let ext = parse_external(&s);
        let layer = if concept {
            None
        } else {
            match route_layer(&docs, &catalog, &ext.book, &ext.layer) {
                Ok(id) => Some(id),
                Err(msg) => {
                    issues.push(format!("导入失败（{msg}）：{}", rel.display()));
                    continue;
                }
            }
        };
        let mut x = json!({
            "kind": if concept { "concept" } else { "note" },
            "title": p.file_stem().unwrap_or_default().to_string_lossy(),
            "text": ext.body,
            "frontmatter": ext.frontmatter,
        });
        if let Some(l) = layer {
            x["layer"] = json!(l);
        }
        let id = store::add(&tx, &mut docs, x)?;
        paths.insert(id.clone(), rel.clone());
        let new = encode(
            &docs[&id],
            &Env {
                docs: &docs,
                paths: &paths,
                protocol: protocol_enabled,
                book_titles: &titles,
            },
        );
        write(root, &p, Some(&s), &new)?;
        track(&tx, &id, &rel, &new, &docs[&id])?;
        set_context(&tx, &id, &new)?;
        scanned.insert(id.clone(), new);
        names.push(id);
        changed += 1;
    }

    let mut ids: Vec<_> = docs.keys().cloned().collect();
    ids.sort_by_key(|id| (docs[id]["created"].as_u64(), id.clone()));
    let mut groups = BTreeMap::<PathBuf, Vec<String>>::new();
    for p in generated.keys() {
        groups.entry(p.clone()).or_default();
    }
    groups.entry("首页.md".into()).or_default();
    groups.entry("05-待重新关联/待确认.md".into()).or_default();

    // Pass 2: reconcile tracked/generated docs with the filesystem.
    for id in ids {
        let mut x = docs[&id].clone();
        if !matches!(field(&x, "kind"), "note" | "concept") || duplicates.contains(&id) {
            continue;
        }
        let layer = docs.get(field(&x, "layer")).cloned().unwrap_or(V::Null);
        if layer["deleted"] == true && x["deleted"] != true {
            continue;
        }
        let prev = tracked.get(&id);
        let mut rel = paths
            .get(&id)
            .cloned()
            .or_else(|| prev.map(|v| v.0.clone()))
            .unwrap_or_else(|| default_path(&x));
        let old = scanned.get(&id).map(String::as_str);
        if old.is_none() && prev.is_none() && x["deleted"] == true {
            continue;
        }
        if old.is_none() && root.join(&rel).exists() {
            if prev.is_some() {
                continue;
            }
            rel = rel.with_file_name(format!("{}-{:.8}.md", safe(field(&x, "title")), id));
            if root.join(&rel).exists() {
                issues.push(format!("重名 {}", rel.display()));
                continue;
            }
        }
        let p = root.join(&rel);
        checked(root, &p)?;
        let dirty = prev.is_some_and(|v| Some(v.2) != x["rev"].as_i64());
        let external = match (prev, old) {
            (Some(t), Some(s)) => t.1 != hash(s),
            (Some(_), None) => true,
            (None, Some(_)) => !names.contains(&id),
            _ => false,
        };
        let mut paused = false;
        if external {
            let token = hash(format!(
                "{}:{:?}:{}",
                x["rev"],
                rel,
                old.unwrap_or_default()
            ));
            let parsed_old = old.and_then(decode);
            let (title, body, fm) = match &parsed_old {
                Some(d) => (d.title.clone(), d.text.clone(), d.frontmatter.clone()),
                None => (
                    field(&x, "title").to_string(),
                    field(&x, "text").to_string(),
                    x["frontmatter"].as_str().unwrap_or("").to_string(),
                ),
            };
            let (new_ctx_hash, legacy_hash, forward_only) = {
                let env = Env {
                    docs: &docs,
                    paths: &paths,
                    protocol: protocol_enabled,
                    book_titles: &titles,
                };
                (
                    hash(env.ctx(&x, CtxMode::New).trim()),
                    hash(env.ctx(&x, CtxMode::Legacy).trim()),
                    env.ctx(&x, CtxMode::Forward),
                )
            };
            // Only a real user edit of the generated reference area counts as
            // a context conflict. Format upgrades, new backlinks and old
            // generated chapters auto-refresh instead of blocking the import.
            let context_edited = match old {
                None => false,
                Some(s) => {
                    let actual_ctx = context_of(s);
                    let actual_hash = hash(actual_ctx);
                    if actual_hash == new_ctx_hash {
                        false
                    } else if let Some(prev_hash) = context_hashes.get(&id) {
                        actual_hash != *prev_hash
                    } else {
                        let forward_hash = hash(forward_only.trim());
                        let generated = actual_hash == legacy_hash
                            || actual_hash == forward_hash
                            || without_backlinks(actual_ctx) == without_backlinks(&forward_only);
                        !generated
                    }
                }
            };
            let chosen = decision["id"] == id && decision["token"] == token;
            if layer["locked"] == true {
                issues.push(format!("图层已锁定 {}", rel.display()));
                paused = true
            } else if !chosen
                && (dirty
                    || old.is_none()
                    || x["deleted"] == true
                    || prev.is_none()
                    || context_edited)
            {
                conflicts.push(json!({"id":id,"token":token,"path":rel,"title":title,"text":body,"deleted":old.is_none(),"contextChanged":context_edited}));
                paused = true
            } else if !chosen || decision["use"] != "local" {
                let merge = chosen && decision["use"] == "merge";
                let mut next = x.clone();
                next["title"] = if merge {
                    decision["title"].clone()
                } else {
                    json!(title)
                };
                next["text"] = if merge {
                    decision["text"].clone()
                } else {
                    json!(body)
                };
                next["frontmatter"] = json!(fm);
                next["deleted"] = json!(!merge && old.is_none());
                let fm_changed = x["frontmatter"].as_str().unwrap_or("") != fm;
                if next["deleted"] == true
                    || next["title"] != x["title"]
                    || next["text"] != x["text"]
                    || fm_changed
                {
                    store::add(&tx, &mut docs, next)?;
                    x = docs[&id].clone();
                    names.push(id.clone());
                }
            }
        }
        if x["deleted"] == true {
            if paused {
                continue;
            }
            if let Some(old) = old {
                let dest = root.join(".trash").join(format!(
                    "{}-{}",
                    store::key(),
                    p.file_name().unwrap().to_string_lossy()
                ));
                checked(root, &dest)?;
                fs::create_dir_all(dest.parent().unwrap())?;
                if read(&p)? != old {
                    return Err("笔记正被编辑，请重试".into());
                }
                fs::rename(&p, dest)?;
                changed += 1;
            }
            tx.execute("delete from files where id=?1", [&id])?;
            tx.execute("delete from sync_context where id=?1", [&id])?;
            continue;
        }
        if !paused {
            let new = encode(
                &x,
                &Env {
                    docs: &docs,
                    paths: &paths,
                    protocol: protocol_enabled,
                    book_titles: &titles,
                },
            );
            // ext=false files always follow the freshly generated content, so
            // backlink changes and format upgrades reach peers automatically.
            if old != Some(&new) {
                write(root, &p, old, &new)?;
                changed += 1
            }
            track(&tx, &id, &rel, &new, &x)?;
            set_context(&tx, &id, &new)?;
        }
        paths.insert(id.clone(), rel.clone());
        let link = reference(&rel, &x);
        groups
            .entry("首页.md".into())
            .or_default()
            .push(link.clone());
        if let Some(ch) = x["chapter"].as_str() {
            let path = format!(
                "01-原文摘录/{}/{}-{}.md",
                safe(field(&x, "book")),
                safe(field(&x, "chapterTitle")),
                safe(ch)
            );
            groups.entry(path.into()).or_default().push(format!(
                "{}\n\n> {}",
                link,
                field(&x, "quote").replace('\n', "\n> ")
            ));
        }
        let mut tags = extract_tags(field(&x, "text"));
        tags.sort();
        tags.dedup();
        for tag in tags {
            groups
                .entry(format!("04-标签索引/{}.md", safe(&tag)).into())
                .or_default()
                .push(link.clone())
        }
        if x["pending"] == true {
            groups
                .entry("05-待重新关联/待确认.md".into())
                .or_default()
                .push(link)
        }
    }
    for id in names {
        let text = field(&docs[&id], "text").to_string();
        for part in text.split("[[").skip(1) {
            if let Some((n, _)) = part.split_once("]]") {
                let n = n.split('|').next().unwrap_or("");
                if !n.is_empty()
                    && !docs
                        .values()
                        .any(|x| x["kind"] == "concept" && x["title"] == n)
                {
                    store::add(
                        &tx,
                        &mut docs,
                        json!({"kind":"concept","title":n,"text":""}),
                    )?;
                }
            }
        }
    }
    for (rel, links) in groups {
        let path = root.join(&rel);
        checked(root, &path)?;
        let body = format!(
            "# {}\n\n{}\n",
            path.file_stem().unwrap().to_string_lossy(),
            links.join("\n\n")
        );
        let old = if path.exists() {
            Some(read(&path)?)
        } else {
            None
        };
        if old.as_ref() == Some(&body) {
            continue;
        }
        if old
            .as_ref()
            .is_some_and(|v| generated.get(&rel) != Some(&hash(v)))
        {
            issues.push(format!("索引已修改，保留 {}", rel.display()));
            continue;
        }
        write(root, &path, old.as_deref(), &body)?;
        tx.execute(
            "insert or replace into generated values(?1,?2)",
            params![rel.to_string_lossy(), hash(body)],
        )?;
        changed += 1
    }
    tx.commit()?;
    Ok(json!({"changed":changed,"conflicts":conflicts,"issues":issues,"at":store::now()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Result<(PathBuf, Connection)> {
        let root = std::env::temp_dir().join(format!("study-sync-{}", store::key()));
        fs::create_dir_all(root.join("data"))?;
        let c = Connection::open(root.join("data/ismism.db"))?;
        c.execute_batch(
            "pragma user_version=2;
             create table versions(seq integer primary key,id text,doc text);
             create table books(id text,meta text);
             create table chapters(id text,body text);
             create table generated(path text primary key,hash text);
             create table files(id text primary key,path text,hash text,rev integer);
             create table app_state(key text primary key,val text not null,updated_at integer not null);",
        )?;
        Ok((root, c))
    }
    fn seed(c: &mut Connection, docs: &[V]) -> Result<()> {
        let mut all = store::latest(c)?;
        for d in docs {
            store::add(c, &mut all, d.clone())?;
        }
        Ok(())
    }
    fn patch_doc(c: &mut Connection, id: &str, patch: V) -> Result<()> {
        let mut all = store::latest(c)?;
        let mut x = all[id].clone();
        for (k, v) in patch.as_object().unwrap() {
            x[k] = v.clone();
        }
        store::add(c, &mut all, x)?;
        Ok(())
    }
    fn run_sync(c: &mut Connection, root: &Path, protocol: bool) -> Result<V> {
        run(c, &root.join("vault"), &V::Null, protocol)
    }
    fn put(root: &Path, rel: &str, body: &str) -> Result<()> {
        let p = root.join("vault").join(rel);
        fs::create_dir_all(p.parent().unwrap())?;
        fs::write(p, body)?;
        Ok(())
    }
    fn get(root: &Path, rel: &str) -> Result<String> {
        Ok(read(&root.join("vault").join(rel))?)
    }
    fn list_md(root: &Path) -> Result<Vec<String>> {
        let mut out = vec![];
        collect(&root.join("vault"), &mut out)?;
        let base = root.join("vault");
        let mut rel: Vec<String> = out
            .iter()
            .map(|p| p.strip_prefix(&base).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        rel.sort();
        Ok(rel)
    }
    fn arr(v: &V, k: &str) -> Vec<V> {
        v[k].as_array().cloned().unwrap_or_default()
    }
    fn set_tracked(c: &Connection, id: &str, rel: &str, body: &str) -> Result<()> {
        let rev = store::latest(c)?[id]["rev"].as_i64().unwrap_or(0);
        c.execute(
            "insert or replace into files(id,path,hash,rev) values(?1,?2,?3,?4)",
            params![id, rel, hash(body), rev],
        )?;
        Ok(())
    }
    fn set_context_hash(c: &Connection, id: &str, body: Option<&str>) -> Result<()> {
        c.execute_batch(CONTEXT_TABLE)?;
        match body {
            Some(b) => {
                c.execute(
                    "insert or replace into sync_context(id,hash) values(?1,?2)",
                    params![id, hash(context_of(b))],
                )?;
            }
            None => {
                c.execute("delete from sync_context where id=?1", [id])?;
            }
        }
        Ok(())
    }

    #[test]
    fn pdf_backlinks_name_the_note_even_for_scan_pages() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(&mut c, &[
            json!({"id":"first","kind":"layer","title":"初读","visible":true}),
            json!({"id":"region","kind":"note","layer":"first","title":"区域","text":"备注",
                   "book":"扫描册","chapter":"ch-9","chapterTitle":"第 i 页","pdfRect":[0.1,0.2,0.4,0.5]}),
        ])?;
        run_sync(&mut c, &root, true)?;
        let path: String = c.query_row("select path from files where id='region'", [], |r| r.get(0))?;
        assert!(get(&root, &path)?.contains("[第 i 页](studyreader://note/region)"));
        let again = run_sync(&mut c, &root, true)?;
        assert!(arr(&again, "conflicts").is_empty());
        drop(c);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    /// Byte-for-byte parity with the Python encoder (`alpha` sample supplied
    /// by backend-audit) — forward links, backlinks, frontmatter and spacing.
    #[test]
    fn encode_matches_python_reference_bytes() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"alpha","kind":"note","layer":"first","title":"甲","text":"正文A","frontmatter":"tags:\n  - 哲学\naliases: [甲]"}),
                json!({"id":"beta","kind":"note","layer":"first","title":"乙","text":"正文B"}),
                json!({"id":"c1","kind":"concept","title":"理念","text":"概念正文"}),
            ],
        )?;
        run_sync(&mut c, &root, true)?;
        patch_doc(
            &mut c,
            "alpha",
            json!({"links":[{"id":"beta","type":"补充"},{"id":"c1","type":"引用"}]}),
        )?;
        patch_doc(&mut c, "beta", json!({"links":[{"id":"alpha","type":"反驳"}]}))?;
        patch_doc(&mut c, "c1", json!({"links":[{"id":"alpha","type":"关联"}]}))?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");

        let expect_alpha = "---\nism-id: alpha\ntags:\n  - 哲学\naliases: [甲]\n---\n# 甲\n\n正文A\n\n<!-- ism-context -->\n补充 [[02-阅读笔记/乙-beta|乙]]\n\n引用 [[03-概念词典/理念|理念]]\n\n被引用（反驳） [[02-阅读笔记/乙-beta|乙]]\n\n被引用（关联） [[03-概念词典/理念|理念]]\n\n";
        let expect_beta = "---\nism-id: beta\n---\n# 乙\n\n正文B\n\n<!-- ism-context -->\n反驳 [[02-阅读笔记/甲-alpha|甲]]\n\n被引用（补充） [[02-阅读笔记/甲-alpha|甲]]\n\n";
        let expect_c1 = "---\nism-id: c1\n---\n# 理念\n\n概念正文\n\n<!-- ism-context -->\n关联 [[02-阅读笔记/甲-alpha|甲]]\n\n被引用（引用） [[02-阅读笔记/甲-alpha|甲]]\n\n";
        assert_eq!(get(&root, "02-阅读笔记/甲-alpha.md")?, expect_alpha);
        assert_eq!(get(&root, "02-阅读笔记/乙-beta.md")?, expect_beta);
        assert_eq!(get(&root, "03-概念词典/理念.md")?, expect_c1);
        // Duplicate (type, target) links are emitted once, in first-seen order.
        patch_doc(
            &mut c,
            "alpha",
            json!({"links":[{"id":"beta","type":"补充"},{"id":"beta","type":"补充"},{"id":"c1","type":"引用"},{"id":"beta","type":"补充"}]}),
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert_eq!(get(&root, "02-阅读笔记/甲-alpha.md")?, expect_alpha);
        Ok(())
    }

    #[test]
    fn link_changes_refresh_peer_context_and_removals_clean_backlinks() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"alpha","kind":"note","layer":"first","title":"甲","text":"正文A"}),
                json!({"id":"beta","kind":"note","layer":"first","title":"乙","text":"正文B"}),
                json!({"id":"c1","kind":"concept","title":"理念","text":"概念正文"}),
            ],
        )?;
        let first = run_sync(&mut c, &root, true)?;
        assert_eq!(first["changed"], 5, "{first}"); // 首页 + 待确认 + 3 docs
        // Adding a link must update BOTH files even though beta/c1 revs are untouched.
        patch_doc(&mut c, "alpha", json!({"links":[{"id":"beta","type":"补充"}]}))?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(res["changed"].as_i64().unwrap() >= 2, "{res}");
        let a = get(&root, "02-阅读笔记/甲-alpha.md")?;
        let b = get(&root, "02-阅读笔记/乙-beta.md")?;
        assert!(a.contains("补充 [[02-阅读笔记/乙-beta|乙]]"), "{a}");
        assert!(b.contains("被引用（补充） [[02-阅读笔记/甲-alpha|甲]]"), "{b}");
        assert!(!a.contains("被引用"));
        // Removing the link removes both the forward reference and the peer backlink.
        patch_doc(&mut c, "alpha", json!({"links":[]}))?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let a = get(&root, "02-阅读笔记/甲-alpha.md")?;
        let b = get(&root, "02-阅读笔记/乙-beta.md")?;
        assert!(!a.contains("补充"));
        assert!(!b.contains("被引用"), "{b}");
        // A deleted source stops contributing backlinks; its file is trashed.
        patch_doc(&mut c, "alpha", json!({"links":[{"id":"beta","type":"补充"}]}))?;
        run_sync(&mut c, &root, true)?;
        assert!(get(&root, "02-阅读笔记/乙-beta.md")?.contains("被引用（补充）"));
        patch_doc(&mut c, "alpha", json!({"deleted":true}))?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(!root.join("vault/02-阅读笔记/甲-alpha.md").exists());
        assert!(root.join("vault/.trash").is_dir());
        let b = get(&root, "02-阅读笔记/乙-beta.md")?;
        assert!(!b.contains("被引用"), "{b}");
        let rows: i64 = c.query_row(
            "select count(*) from sync_context where id='alpha'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(rows, 0);
        Ok(())
    }

    #[test]
    fn protocol_toggle_rewrites_chapter_links_and_book_fallbacks() -> Result<()> {
        let (root, mut c) = fixture()?;
        c.execute(
            "insert into books(id,meta) values(?1,?2)",
            params!["bbook", json!({"name":"我的导入书"}).to_string()],
        )?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"imp","kind":"layer","title":"第一遍阅读","visible":true,"scope":"bbook"}),
                json!({"id":"n1","kind":"note","layer":"first","title":"甲","text":"正文A","chapter":"v1_01-sec-1","chapterTitle":"第一章","book":"实在论"}),
                json!({"id":"n2","kind":"note","layer":"first","title":"乙","text":"正文B","chapter":"v1_02-sec-1","chapterTitle":"第二章"}),
                json!({"id":"n3","kind":"note","layer":"imp","title":"丙","text":"正文C","chapter":"ch-9","chapterTitle":"导入章"}),
                json!({"id":"n4","kind":"note","layer":"first","title":"丁","text":"正文D","chapter":"v1_03-sec-1","chapterTitle":"第三章","book":"自定义书名"}),
            ],
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let a = get(&root, "02-阅读笔记/甲-n1.md")?;
        assert!(a.contains("[第一章](studyreader://open/v1_01-sec-1)"), "{a}");
        assert!(!a.contains("127.0.0.1:8765"));
        assert!(!a.contains("原文出处"));
        // protocol disabled: manual sync rewrites existing files to plain text.
        let res = run_sync(&mut c, &root, false)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(res["changed"].as_i64().unwrap() >= 3, "{res}");
        let a = get(&root, "02-阅读笔记/甲-n1.md")?;
        assert!(a.contains("原文出处：实在论 · 第一章（v1_01-sec-1）"), "{a}");
        assert!(!a.contains("studyreader://"));
        assert!(!a.contains("127.0.0.1:8765"));
        // No doc.book -> fall back to the layer scope's library/book name.
        let b = get(&root, "02-阅读笔记/乙-n2.md")?;
        assert!(b.contains("原文出处：红色经典 · 第二章（v1_02-sec-1）"), "{b}");
        let d = get(&root, "02-阅读笔记/丁-n4.md")?;
        assert!(d.contains("原文出处：自定义书名 · 第三章（v1_03-sec-1）"), "{d}");
        // Imported book scope -> DB meta.name.
        let cc = get(&root, "02-阅读笔记/丙-n3.md")?;
        assert!(cc.contains("原文出处：我的导入书 · 导入章（ch-9）"), "{cc}");
        // Re-enabling the protocol restores Markdown links on all three.
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let a = get(&root, "02-阅读笔记/甲-n1.md")?;
        assert!(a.contains("[第一章](studyreader://open/v1_01-sec-1)"), "{a}");
        let b = get(&root, "02-阅读笔记/乙-n2.md")?;
        assert!(b.contains("[第二章](studyreader://open/v1_02-sec-1)"), "{b}");
        let cc = get(&root, "02-阅读笔记/丙-n3.md")?;
        assert!(cc.contains("[导入章](studyreader://open/ch-9)"), "{cc}");
        Ok(())
    }

    #[test]
    fn multiline_frontmatter_is_preserved_on_import_and_external_edits() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true})],
        )?;
        let raw = "---\nbook: 主义主义\nlayer: 第一遍阅读\ntags:\n  - 哲学\n# 保留注释\naliases: [a, b]\ndate: 2026-12-21\n---\n\n# 自定义标题行\n\n正文第一段\n";
        put(&root, "02-阅读笔记/外部笔记.md", raw)?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let docs = store::latest(&c)?;
        let imported = docs
            .values()
            .find(|x| x["kind"] == "note")
            .ok_or("note not imported")?;
        let id = field(imported, "id").to_string();
        assert_eq!(imported["layer"], "first");
        assert_eq!(imported["title"], "外部笔记");
        assert_eq!(
            imported["frontmatter"],
            "tags:\n  - 哲学\n# 保留注释\naliases: [a, b]\ndate: 2026-12-21"
        );
        assert_eq!(
            imported["text"],
            "# 自定义标题行\n\n正文第一段\n"
        );
        // The body's trailing newline is part of `text`, so it stays before the
        // two-newline context separator (round-trips byte-for-byte).
        let file = format!(
            "---\nism-id: {id}\ntags:\n  - 哲学\n# 保留注释\naliases: [a, b]\ndate: 2026-12-21\n---\n# 外部笔记\n\n# 自定义标题行\n\n正文第一段\n\n\n<!-- ism-context -->\n"
        );
        assert_eq!(get(&root, "02-阅读笔记/外部笔记.md")?, file);
        assert!(!file.contains("book:"));
        assert!(!file.contains("layer:"));
        // External edit: add a YAML field/comment and append body text.
        let edited = file.replace("date: 2026-12-21\n", "date: 2026-12-21\nrating: 5 # 星\n").replace("正文第一段\n", "正文第一段\n追加正文\n");
        put(&root, "02-阅读笔记/外部笔记.md", &edited)?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let docs = store::latest(&c)?;
        assert_eq!(
            docs[&id]["frontmatter"],
            "tags:\n  - 哲学\n# 保留注释\naliases: [a, b]\ndate: 2026-12-21\nrating: 5 # 星"
        );
        assert_eq!(docs[&id]["text"], "# 自定义标题行\n\n正文第一段\n追加正文\n");
        assert_eq!(docs[&id]["layer"], "first");
        let body = get(&root, "02-阅读笔记/外部笔记.md")?;
        assert!(body.contains("rating: 5 # 星\n---\n# 外部笔记"));
        assert!(body.contains("追加正文"));
        // Clearing custom YAML returns to the legacy single-line frontmatter.
        let bare = format!("---\nism-id: {id}\n---\n# 外部笔记\n\n新正文\n\n<!-- ism-context -->\n");
        put(&root, "02-阅读笔记/外部笔记.md", &bare)?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let docs = store::latest(&c)?;
        assert_eq!(docs[&id]["frontmatter"], "");
        assert_eq!(docs[&id]["text"], "新正文");
        let body = get(&root, "02-阅读笔记/外部笔记.md")?;
        assert_eq!(
            body,
            format!("---\nism-id: {id}\n---\n# 外部笔记\n\n新正文\n\n<!-- ism-context -->\n")
        );
        Ok(())
    }

    #[test]
    fn legacy_single_line_documents_parse_and_upgrade() -> Result<()> {
        let d = decode("---\nism-id: x_1\n---\n# T\n\nB\n\n<!-- ism-context -->\n").unwrap();
        assert_eq!((d.id.as_str(), d.title.as_str(), d.text.as_str()), ("x_1", "T", "B"));
        assert_eq!(d.frontmatter, "");
        let d = decode("---\nism-id: \"x_2\"\ntags:\n  - a\n---\n# T\n\nB\n\n<!-- ism-context -->\n").unwrap();
        assert_eq!(d.id, "x_2");
        assert_eq!(d.frontmatter, "tags:\n  - a");
        // Without a context marker the legacy parser refuses the file.
        assert!(decode("---\nism-id: x\n---\n# T\n\nB\n").is_none());
        assert!(decode("---\nism-id: bad id\n---\n# T\n\nB\n\n<!-- ism-context -->\n").is_none());

        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"old","kind":"note","layer":"first","title":"旧笔记","text":"旧正文","chapter":"v1_01-sec-1","chapterTitle":"第一章","book":"实在论"}),
            ],
        )?;
        let legacy = "---\nism-id: old\n---\n# 旧笔记\n\n旧正文\n\n<!-- ism-context -->\n[第一章](http://127.0.0.1:8765/#v1_01-sec-1)\n\n";
        put(&root, "02-阅读笔记/旧笔记-old.md", legacy)?;
        set_tracked(&c, "old", "02-阅读笔记/旧笔记-old.md", legacy)?;
        set_context_hash(&c, "old", None)?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");
        let body = get(&root, "02-阅读笔记/旧笔记-old.md")?;
        assert!(body.contains("[第一章](studyreader://open/v1_01-sec-1)"), "{body}");
        assert!(!body.contains("127.0.0.1:8765"));
        assert_eq!(store::latest(&c)?["old"]["text"], "旧正文");
        assert_eq!(store::latest(&c)?["old"]["rev"], 1);
        Ok(())
    }

    fn routing_fixture() -> Result<(PathBuf, Connection)> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"l_ism_a","kind":"layer","title":"第一遍阅读","order":0,"visible":true,"scope":"ismism"}),
                json!({"id":"l_ism_invis","kind":"layer","title":"隐藏层","order":-5,"visible":false,"scope":"ismism"}),
                json!({"id":"l_ism_locked","kind":"layer","title":"锁定层","order":1,"locked":true,"visible":true,"scope":"ismism"}),
                json!({"id":"l_ism_second","kind":"layer","title":"第二遍阅读","order":2,"visible":true,"scope":"ismism"}),
                json!({"id":"l_imp_a","kind":"layer","title":"第一遍阅读","order":0,"visible":true,"scope":"b0123456789abcdef0123456789abcdef"}),
                json!({"id":"l_imp_b","kind":"layer","title":"精读层","order":1,"visible":true,"scope":"b0123456789abcdef0123456789abcdef"}),
                json!({"id":"l_arch","kind":"layer","title":"归档层","order":0,"visible":true,"scope":"barch"}),
                json!({"id":"l_hidden","kind":"layer","title":"隐身层","order":0,"visible":false,"scope":"bother"}),
            ],
        )?;
        for (id, meta) in [
            ("b0123456789abcdef0123456789abcdef", json!({"name":"导入书","author":"某人"})),
            ("barch", json!({"name":"归档书","archived":true})),
            ("bother", json!({"name":"另一本书"})),
        ] {
            c.execute(
                "insert into books(id,meta) values(?1,?2)",
                params![id, meta.to_string()],
            )?;
        }
        Ok((root, c))
    }
    fn layer_of(c: &Connection, title: &str) -> Result<String> {
        let docs = store::latest(c)?;
        let x = docs
            .values()
            .find(|x| x["kind"] == "note" && field(x, "title") == title)
            .ok_or_else(|| format!("note {title} not imported"))?;
        Ok(field(x, "layer").to_string())
    }
    fn note_text(c: &Connection, title: &str) -> Result<String> {
        let docs = store::latest(c)?;
        let x = docs
            .values()
            .find(|x| x["kind"] == "note" && field(x, "title") == title)
            .ok_or_else(|| format!("note {title} not imported"))?;
        Ok(field(x, "text").to_string())
    }

    #[test]
    fn external_markdown_routing_success_paths() -> Result<()> {
        let (root, mut c) = routing_fixture()?;
        // 1) No routing fields: first visible+unlocked ismism layer (invisible
        // and locked layers with lower order must be skipped).
        put(&root, "02-阅读笔记/自动.md", "自动正文\n")?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert_eq!(layer_of(&c, "自动")?, "l_ism_a");
        assert_eq!(note_text(&c, "自动")?, "自动正文\n");
        // 2) Explicit book + layer inside that book's scope; route fields removed.
        put(
            &root,
            "02-阅读笔记/导入书层.md",
            "---\nbook: 导入书\nlayer: 精读层\ntags: [研究]\n---\n导入正文\n",
        )?;
        // 3) Explicit layer id only.
        put(
            &root,
            "02-阅读笔记/按ID.md",
            "---\nlayer: l_imp_b\n---\n按ID正文\n",
        )?;
        // 4) Embedded volume name -> ismism scope.
        put(
            &root,
            "02-阅读笔记/五卷名.md",
            "---\nbook: 共产党宣言（博古译本）\nlayer: 第二遍阅读\n---\n五卷正文\n",
        )?;
        // 5) Series alias (current + legacy) maps to ismism, first writable layer in that scope.
        put(
            &root,
            "02-阅读笔记/系列名.md",
            "---\nbook: 红色经典\n---\n系列正文\n",
        )?;
        put(
            &root,
            "02-阅读笔记/旧系列名.md",
            "---\nbook: 主义主义\n---\n旧系列兼容正文\n",
        )?;
        // 6) Imported book name only -> first writable layer of that book.
        put(
            &root,
            "02-阅读笔记/仅书名.md",
            "---\nbook: 导入书\n---\n仅书正文\n",
        )?;
        // 7) Imported book slug + scoped title.
        put(
            &root,
            "02-阅读笔记/按slug.md",
            "---\nbook: b0123456789abcdef0123456789abcdef\nlayer: 精读层\n---\nslug正文\n",
        )?;
        // 8) Explicit invisible layer is allowed (visible only matters for auto).
        put(
            &root,
            "02-阅读笔记/显式隐身层.md",
            "---\nlayer: 隐身层\n---\n隐身正文\n",
        )?;
        // 9) Quoted scalars + inline comment stripping.
        put(
            &root,
            "02-阅读笔记/引号注释.md",
            "---\nbook: \"导入书\" # 指定图书\nlayer: '精读层' # 指定图层\n---\n引号正文\n",
        )?;
        // 10) Archived book still exists -> allowed (aligned with Python).
        put(
            &root,
            "02-阅读笔记/归档书.md",
            "---\nbook: 归档书\nlayer: 归档层\n---\n归档正文\n",
        )?;

        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert_eq!(layer_of(&c, "导入书层")?, "l_imp_b");
        assert_eq!(layer_of(&c, "按ID")?, "l_imp_b");
        assert_eq!(layer_of(&c, "五卷名")?, "l_ism_second");
        assert_eq!(layer_of(&c, "系列名")?, "l_ism_a");
        assert_eq!(layer_of(&c, "旧系列名")?, "l_ism_a");
        assert_eq!(layer_of(&c, "仅书名")?, "l_imp_a");
        assert_eq!(layer_of(&c, "按slug")?, "l_imp_b");
        assert_eq!(layer_of(&c, "显式隐身层")?, "l_hidden");
        assert_eq!(layer_of(&c, "引号注释")?, "l_imp_b");
        assert_eq!(layer_of(&c, "归档书")?, "l_arch");
        let docs = store::latest(&c)?;
        let imported = docs
            .values()
            .find(|x| x["kind"] == "note" && field(x, "title") == "导入书层")
            .unwrap();
        assert_eq!(imported["frontmatter"], "tags: [研究]");
        assert_eq!(imported["text"], "导入正文\n");
        let file = get(&root, "02-阅读笔记/导入书层.md")?;
        assert!(file.starts_with("---\nism-id: "), "{file}");
        assert!(file.contains("\ntags: [研究]\n---\n# 导入书层\n\n导入正文\n"), "{file}");
        assert!(!file.contains("book:"));
        assert!(!file.contains("layer:"));
        // Routing fields only -> stored frontmatter is an explicit empty string.
        let only_route = docs
            .values()
            .find(|x| x["kind"] == "note" && field(x, "title") == "按ID")
            .unwrap();
        assert_eq!(only_route["frontmatter"], "");
        Ok(())
    }

    #[test]
    fn external_markdown_routing_errors_keep_original_bytes() -> Result<()> {
        let (root, mut c) = routing_fixture()?;
        let cases: Vec<(&str, &str)> = vec![
            // Ambiguous title across two books (ismism + imported).
            ("歧义.md", "---\nlayer: 第一遍阅读\n---\n歧义正文\n"),
            // Explicit layer id belonging to another book when book is given.
            ("跨书ID.md", "---\nbook: 导入书\nlayer: l_ism_a\n---\n跨书正文\n"),
            // Locked / deleted / missing targets.
            ("锁定层.md", "---\nlayer: 锁定层\n---\n锁定正文\n"),
            ("不存在书.md", "---\nbook: 不存在的书\n---\n不存在正文\n"),
            ("不存在层.md", "---\nlayer: 不存在层\n---\n不存在层正文\n"),
            // Empty explicit values count as explicit -> invalid.
            ("空书.md", "---\nbook:   # 空\n---\n空书正文\n"),
            ("空层.md", "---\nlayer:\n---\n空层正文\n"),
            // Book exists but has no writable layer (only invisible one).
            ("无可写层.md", "---\nbook: 另一本书\n---\n无可写正文\n"),
        ];
        for (name, body) in &cases {
            put(&root, &format!("02-阅读笔记/{name}"), body)?;
        }
        let before: HashMap<String, Vec<u8>> = cases
            .iter()
            .map(|(n, _)| {
                (
                    n.to_string(),
                    fs::read(root.join("vault/02-阅读笔记").join(n)).unwrap(),
                )
            })
            .collect();
        let docs_before = store::latest(&c)?.len();
        let res = run_sync(&mut c, &root, true)?;
        let issues = arr(&res, "issues");
        assert_eq!(issues.len(), cases.len(), "{res}");
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert_eq!(store::latest(&c)?.len(), docs_before);
        for (name, body) in &cases {
            let after = fs::read(root.join("vault/02-阅读笔记").join(name))?;
            assert_eq!(&after, &before[*name], "original bytes changed for {name}");
            assert_eq!(after, body.as_bytes(), "{name} was rewritten");
        }
        // A deleted explicit target is rejected as well.
        let (root2, mut c2) = routing_fixture()?;
        seed(
            &mut c2,
            &[json!({"id":"gone","kind":"layer","title":"已删层","order":5,"scope":"ismism","deleted":true})],
        )?;
        let raw = "---\nlayer: 已删层\n---\n已删正文\n";
        put(&root2, "02-阅读笔记/已删.md", raw)?;
        let res = run_sync(&mut c2, &root2, true)?;
        assert_eq!(arr(&res, "issues").len(), 1, "{res}");
        assert_eq!(get(&root2, "02-阅读笔记/已删.md")?, raw);
        assert!(!store::latest(&c2)?.values().any(|x| x["kind"] == "note"));
        Ok(())
    }

    #[test]
    fn auto_fallback_skips_locked_ismism_and_then_requires_any_writable_layer() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"z_lock","kind":"layer","title":"锁","scope":"ismism","locked":true,"order":0,"visible":true}),
                json!({"id":"a_hidden","kind":"layer","title":"隐","scope":"bother","order":0,"visible":false}),
                json!({"id":"c_lock","kind":"layer","title":"锁2","scope":"bother","order":1,"locked":true,"visible":true}),
                json!({"id":"b_vis","kind":"layer","title":"可写","scope":"bother","order":3,"visible":true}),
            ],
        )?;
        c.execute(
            "insert into books(id,meta) values(?1,?2)",
            params!["bother", json!({"name":"书二"}).to_string()],
        )?;
        put(&root, "02-阅读笔记/回退.md", "回退正文\n")?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert_eq!(layer_of(&c, "回退")?, "b_vis");
        // Now lock the only writable layer: import must abort and keep bytes.
        patch_doc(&mut c, "b_vis", json!({"locked":true}))?;
        let raw = "---\nbook: 书二\n---\n回退二正文\n";
        put(&root, "02-阅读笔记/回退二.md", raw)?;
        let res = run_sync(&mut c, &root, true)?;
        assert_eq!(arr(&res, "issues").len(), 1, "{res}");
        assert_eq!(get(&root, "02-阅读笔记/回退二.md")?, raw);
        assert!(!store::latest(&c)?.values().any(|x| field(x, "title") == "回退二"));
        Ok(())
    }

    #[test]
    fn concept_directory_always_imports_globally_and_keeps_yaml() -> Result<()> {
        let (root, mut c) = routing_fixture()?;
        put(
            &root,
            "03-概念词典/子目录/理念概念.md",
            "---\nbook: 不存在的书\nlayer: 不存在层\ntags: [概念]\n---\n概念正文\n",
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        let docs = store::latest(&c)?;
        let x = docs
            .values()
            .find(|x| field(x, "title") == "理念概念")
            .ok_or("concept not imported")?;
        assert_eq!(x["kind"], "concept");
        assert!(x.get("layer").is_none() || x["layer"].is_null());
        assert_eq!(x["frontmatter"], "tags: [概念]");
        assert_eq!(x["text"], "概念正文\n");
        let body = get(&root, "03-概念词典/子目录/理念概念.md")?;
        assert!(body.contains("tags: [概念]\n---\n# 理念概念\n\n概念正文\n"), "{body}");
        assert!(!body.contains("book:"));
        assert!(!body.contains("layer:"));
        Ok(())
    }

    #[test]
    fn context_upgrade_auto_refreshes_and_real_context_edits_conflict() -> Result<()> {
        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"a","kind":"note","layer":"first","title":"甲","text":"正文A","chapter":"v1_01-sec-1","chapterTitle":"第一章","book":"实在论"}),
                json!({"id":"b","kind":"note","layer":"first","title":"乙","text":"正文B"}),
            ],
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let rel_a = "02-阅读笔记/甲-a.md";
        let rel_b = "02-阅读笔记/乙-b.md";
        let fa = root.join("vault").join(rel_a);
        let fb = root.join("vault").join(rel_b);
        assert!(get(&root, rel_a)?.contains("[第一章](studyreader://open/v1_01-sec-1)"));
        // Simulate an old synced database: a now links to b, files still hold
        // the previous generated format (no backlinks), sync_context is empty.
        patch_doc(&mut c, "a", json!({"links":[{"id":"b","type":"补充"}]}))?;
        c.execute("delete from sync_context", [])?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(res["changed"].as_i64().unwrap() >= 2, "{res}");
        assert!(get(&root, rel_a)?.contains("补充 [[02-阅读笔记/乙-b|乙]]"));
        assert!(get(&root, rel_b)?.contains("被引用（补充） [[02-阅读笔记/甲-a|甲]]"));
        let has_ctx: i64 = c.query_row(
            "select count(*) from sync_context where id in ('a','b')",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(has_ctx, 2);

        // Simulate an old DB upgrading while the user also edited the body in
        // a legacy (127.0.0.1 link) file: auto-refresh, never a context conflict.
        let tracked_legacy = "---\nism-id: a\n---\n# 甲\n\n正文A\n\n<!-- ism-context -->\n[第一章](http://127.0.0.1:8765/#v1_01-sec-1)\n\n补充 [[02-阅读笔记/乙-b|乙]]\n\n";
        let edited_legacy = tracked_legacy.replace("正文A", "正文A改");
        fs::write(&fa, &edited_legacy)?;
        set_tracked(&c, "a", rel_a, tracked_legacy)?;
        set_context_hash(&c, "a", None)?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert_eq!(store::latest(&c)?["a"]["text"], "正文A改");
        let body_a = get(&root, rel_a)?;
        assert!(body_a.contains("[第一章](studyreader://open/v1_01-sec-1)"), "{body_a}");
        assert!(body_a.contains("补充 [[02-阅读笔记/乙-b|乙]]"), "{body_a}");
        assert!(!body_a.contains("127.0.0.1:8765"));
        assert!(!body_a.contains("被引用"));

        // Real user edit of the reference area: must be preserved and reported.
        let clean_b = get(&root, rel_b)?;
        let manual = clean_b.replace(
            "被引用（补充） [[02-阅读笔记/甲-a|甲]]\n\n",
            "被引用（补充） [[02-阅读笔记/甲-a|甲]]\n\n用户手写引用说明\n\n",
        );
        assert_ne!(manual, clean_b);
        fs::write(&fb, &manual)?;
        let before_conflict = fs::read(&fb)?;
        let rev_before = store::latest(&c)?["b"]["rev"].clone();
        let res = run_sync(&mut c, &root, true)?;
        let conflicts = arr(&res, "conflicts");
        assert_eq!(conflicts.len(), 1, "{res}");
        assert_eq!(conflicts[0]["id"], "b");
        assert_eq!(conflicts[0]["contextChanged"], true);
        assert_eq!(fs::read(&fb)?, before_conflict);
        assert_eq!(store::latest(&c)?["b"]["rev"], rev_before);
        // Choosing "external" imports the body and regenerates the context.
        let mut decision = conflicts[0].clone();
        decision["use"] = json!("external");
        let res = run(&mut c, &root.join("vault"), &decision, true)?;
        assert!(arr(&res, "conflicts").is_empty(), "{res}");
        let resolved = get(&root, rel_b)?;
        assert_eq!(resolved, clean_b);
        assert!(!resolved.contains("用户手写引用说明"));

        // Now the generated context hash is tracked: silently deleting a
        // backlink line is a real context edit, not a format upgrade.
        let missing_link = clean_b.replace("被引用（补充） [[02-阅读笔记/甲-a|甲]]\n\n", "");
        assert_ne!(missing_link, clean_b);
        fs::write(&fb, &missing_link)?;
        let res = run_sync(&mut c, &root, true)?;
        let conflicts = arr(&res, "conflicts");
        assert_eq!(conflicts.len(), 1, "{res}");
        assert_eq!(conflicts[0]["id"], "b");
        assert_eq!(conflicts[0]["contextChanged"], true);
        assert_eq!(get(&root, rel_b)?, missing_link);
        // Body + context edited together is also flagged, not silently imported.
        let both = missing_link.replace("正文B", "正文B改");
        fs::write(&fb, &both)?;
        let res = run_sync(&mut c, &root, true)?;
        assert_eq!(arr(&res, "conflicts").len(), 1, "{res}");
        assert_eq!(arr(&res, "conflicts")[0]["contextChanged"], true);
        assert_eq!(arr(&res, "conflicts")[0]["text"], "正文B改");
        assert_eq!(get(&root, rel_b)?, both);
        Ok(())
    }

    #[test]
    fn tag_extraction_is_unicode_boundary_precise_and_indexed_deterministically() -> Result<()> {
        assert_eq!(
            extract_tags("#AI 与 #AIR，x#不算；\n#哲学/本体论 #a-b_c #tag. #a b #孤 单 #中文标签\t#制表"),
            vec!["AI", "AIR", "哲学/本体论", "a-b_c", "tag", "a", "孤", "中文标签", "制表"]
        );
        assert_eq!(extract_tags("没有标签"), Vec::<String>::new());
        assert_eq!(extract_tags("##不算 # #空格 后面"), vec!["空格"]);
        assert_eq!(extract_tags("x#不算 y＃全角不算"), Vec::<String>::new());
        assert_eq!(extract_tags("#行首标签\n下一行#不是标签\n下一行 #空白分隔"), vec!["行首标签", "空白分隔"]);
        assert_eq!(extract_tags("甲\n#换行标签"), vec!["换行标签"]);
        assert_eq!(extract_tags("a#b #c"), vec!["c"]);

        let (root, mut c) = fixture()?;
        seed(
            &mut c,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true}),
                json!({"id":"t","kind":"note","layer":"first","title":"标签测试","text":"#AI 与 #AIR 不同，x#不算；\n#哲学 #哲学/本体论 #a-b_c #tag. #a b #孤 单 #中文标签\t#制表\n#AI"}),
            ],
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        let files = list_md(&root)?;
        for tag in ["AI", "AIR", "哲学", "哲学_本体论", "a-b_c", "tag", "a", "孤", "中文标签", "制表"] {
            let rel = format!("04-标签索引/{tag}.md");
            assert!(files.contains(&rel), "missing {rel} in {files:?}");
        }
        assert!(!files.contains(&"04-标签索引/不算.md".to_string()), "{files:?}");
        assert!(!files.contains(&"04-标签索引/孤_单.md".to_string()), "{files:?}");
        let link = "[[02-阅读笔记/标签测试-t|标签测试]]";
        let ai = get(&root, "04-标签索引/AI.md")?;
        assert_eq!(ai, format!("# AI\n\n{link}\n"));
        assert_eq!(get(&root, "04-标签索引/哲学_本体论.md")?, format!("# 哲学_本体论\n\n{link}\n"));
        assert_eq!(get(&root, "04-标签索引/a-b_c.md")?, format!("# a-b_c\n\n{link}\n"));
        // Removing a tag empties its generated index link list on the next sync.
        patch_doc(
            &mut c,
            "t",
            json!({"text":"#AI #中文标签\n删除其余标签"}),
        )?;
        let res = run_sync(&mut c, &root, true)?;
        assert!(arr(&res, "issues").is_empty(), "{res}");
        assert!(!get(&root, "04-标签索引/AIR.md")?.contains(link));
        assert!(get(&root, "04-标签索引/AI.md")?.contains(link));
        assert!(!get(&root, "04-标签索引/哲学.md")?.contains(link));
        Ok(())
    }
}
