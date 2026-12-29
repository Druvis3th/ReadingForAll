use crate::store::{self, Result};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value as V};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_RESPONSE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_BATCH_ITEMS: usize = 20;
const MAX_INPUT_CHARS: usize = 24_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TranslationConfig {
    #[serde(default = "default_provider_id")]
    provider_id: String,
    #[serde(default = "default_base_url")]
    base_url: String,
    #[serde(default = "default_model")]
    model: String,
    #[serde(default = "default_target_lang")]
    target_lang: String,
    #[serde(default)]
    system_prompt: String,
    #[serde(default = "default_batch_chars")]
    batch_chars: usize,
    #[serde(default = "default_timeout_ms")]
    timeout_ms: u64,
}

fn default_provider_id() -> String {
    "openai-compat".to_string()
}
fn default_base_url() -> String {
    "http://127.0.0.1:11434/v1".to_string()
}
fn default_model() -> String {
    "qwen2.5:7b".to_string()
}
fn default_target_lang() -> String {
    "zh-CN".to_string()
}
fn default_batch_chars() -> usize {
    1000
}
fn default_timeout_ms() -> u64 {
    60_000
}

impl Default for TranslationConfig {
    fn default() -> Self {
        Self {
            provider_id: default_provider_id(),
            base_url: default_base_url(),
            model: default_model(),
            target_lang: default_target_lang(),
            system_prompt: String::new(),
            batch_chars: default_batch_chars(),
            timeout_ms: default_timeout_ms(),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct LocalSecrets {
    #[serde(default)]
    api_key: String,
}

fn config_path(profile: &Path) -> PathBuf {
    profile.join("data").join("translation-config.json")
}

fn secrets_path(profile: &Path) -> PathBuf {
    profile.join("local-secrets.json")
}

fn validate_endpoint_url(raw: &str) -> Result<reqwest::Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return Err("翻译接口地址无效".into());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|_| "翻译接口地址格式无效")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("翻译接口地址仅支持 http:// 或 https://".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("翻译接口地址不允许内嵌认证信息".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("翻译接口地址缺少主机名".into());
    }
    Ok(url)
}

fn parse_endpoint_host(raw: &str) -> Result<String> {
    let url = validate_endpoint_url(raw)?;
    Ok(url.host_str().unwrap_or("").to_ascii_lowercase())
}

fn is_local_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1")
}

fn is_deepseek_host(host: &str) -> bool {
    host == "api.deepseek.com" || host.ends_with(".deepseek.com")
}

fn build_request_body(
    host: &str,
    model: &str,
    sys: &str,
    user_msg: &str,
    disable_thinking: bool,
) -> V {
    let mut body = json!({
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": sys},
            {"role": "user", "content": user_msg}
        ]
    });
    if disable_thinking
        && is_deepseek_host(host)
        && !model.to_ascii_lowercase().contains("reasoner")
    {
        body["thinking"] = json!({"type": "disabled"});
    }
    body
}

fn chat_completions_url(base_url: &str) -> Result<String> {
    let mut url = validate_endpoint_url(base_url)?;
    let trimmed_path = url.path().trim_end_matches('/');
    if !trimmed_path.ends_with("/chat/completions") {
        let next_path = if trimmed_path.is_empty() {
            "/chat/completions".to_string()
        } else {
            format!("{trimmed_path}/chat/completions")
        };
        url.set_path(&next_path);
    }
    Ok(url.to_string())
}

fn load_config(profile: &Path) -> TranslationConfig {
    let path = config_path(profile);
    let mut cfg = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<TranslationConfig>(&s).ok())
        .unwrap_or_default();
    cfg.batch_chars = cfg.batch_chars.clamp(300, 6000);
    cfg.timeout_ms = cfg.timeout_ms.clamp(3000, 180_000);
    if cfg.provider_id.trim().is_empty() {
        cfg.provider_id = default_provider_id();
    }
    if cfg.target_lang.trim().is_empty() {
        cfg.target_lang = default_target_lang();
    }
    cfg
}

fn load_secrets(profile: &Path) -> LocalSecrets {
    fs::read_to_string(secrets_path(profile))
        .ok()
        .and_then(|s| serde_json::from_str::<LocalSecrets>(&s).ok())
        .unwrap_or_default()
}

fn config_response(cfg: &TranslationConfig, secrets: &LocalSecrets) -> V {
    let is_local = parse_endpoint_host(&cfg.base_url)
        .map(|h| is_local_host(&h))
        .unwrap_or(false);
    json!({
        "config": cfg,
        "has_api_key": !secrets.api_key.trim().is_empty(),
        "is_local": is_local
    })
}

fn handle_config_get(profile: &Path) -> Result<V> {
    let cfg = load_config(profile);
    let secrets = load_secrets(profile);
    Ok(config_response(&cfg, &secrets))
}

fn handle_config_set(profile: &Path, req: &V) -> Result<V> {
    let mut cfg = load_config(profile);
    let mut secrets = load_secrets(profile);

    if let Some(url) = req["base_url"].as_str() {
        let trimmed = url.trim();
        let _ = parse_endpoint_host(trimmed)?;
        cfg.base_url = trimmed.to_string();
    }
    if let Some(model) = req["model"].as_str() {
        let trimmed = model.trim();
        if trimmed.is_empty() || trimmed.len() > 160 {
            return Err("模型名称无效（需 1–160 字符）".into());
        }
        cfg.model = trimmed.to_string();
    }
    if let Some(lang) = req["target_lang"].as_str() {
        let trimmed = lang.trim();
        if trimmed.is_empty() || trimmed.len() > 32 {
            return Err("目标语言无效".into());
        }
        cfg.target_lang = trimmed.to_string();
    }
    if let Some(prompt) = req["system_prompt"].as_str() {
        cfg.system_prompt = prompt.chars().take(4000).collect();
    }
    if let Some(bc) = req["batch_chars"].as_u64() {
        cfg.batch_chars = (bc as usize).clamp(300, 6000);
    }
    if let Some(tm) = req["timeout_ms"].as_u64() {
        cfg.timeout_ms = tm.clamp(3000, 180_000);
    }
    if let Some(pid) = req["provider_id"].as_str() {
        let trimmed = pid.trim();
        if !trimmed.is_empty() && trimmed.len() <= 64 {
            cfg.provider_id = trimmed.to_string();
        }
    }

    fs::create_dir_all(profile.join("data"))?;
    store::write_atomic(&config_path(profile), &serde_json::to_string_pretty(&cfg)?)?;

    if req["clear_api_key"] == true {
        let sp = secrets_path(profile);
        if sp.exists() {
            fs::remove_file(&sp).map_err(|e| format!("无法删除本机密钥文件：{e}"))?;
        }
        secrets.api_key.clear();
    } else if let Some(key) = req["api_key"].as_str() {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            secrets.api_key = trimmed.to_string();
            store::write_atomic(
                &secrets_path(profile),
                &serde_json::to_string_pretty(&secrets)?,
            )?;
        }
    }

    Ok(config_response(&cfg, &secrets))
}

fn lang_display_name(code: &str) -> &str {
    match code {
        "zh-CN" => "简体中文",
        "zh-TW" => "繁體中文",
        "en" => "English",
        "ja" => "日本語",
        "de" => "Deutsch",
        "fr" => "Français",
        "ru" => "Русский",
        other => other,
    }
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest.find('\n').map(|i| &rest[i + 1..]).unwrap_or(rest);
        if let Some(body) = after_lang.strip_suffix("```") {
            return body.trim();
        }
    }
    trimmed
}

fn parse_batch_translations(raw_content: &str, expected: usize) -> Result<Vec<String>> {
    let stripped = strip_code_fences(raw_content);
    if expected == 1 {
        if let Ok(parsed) = serde_json::from_str::<V>(stripped) {
            if let Some(arr) = parsed["translations"].as_array().or_else(|| parsed.as_array()) {
                if let Some(text) = arr.first().and_then(|x| x["text"].as_str().or_else(|| x.as_str())) {
                    let clean = text.trim();
                    if !clean.is_empty() {
                        return Ok(vec![clean.to_string()]);
                    }
                }
            }
        }
        let clean = stripped.trim();
        if clean.is_empty() {
            return Err("模型返回空译文".into());
        }
        return Ok(vec![clean.to_string()]);
    }

    let parsed: V = serde_json::from_str(stripped)
        .or_else(|_| {
            // Best-effort extraction if model added leading/trailing prose around JSON object
            let start = stripped.find('{').ok_or("模型未返回有效 JSON 批量译文")?;
            let end = stripped.rfind('}').ok_or("模型未返回有效 JSON 批量译文")?;
            if end <= start {
                return Err("模型未返回有效 JSON 批量译文".into());
            }
            serde_json::from_str::<V>(&stripped[start..=end])
                .map_err(|_| "模型返回的批量译文 JSON 解析失败".into())
        })
        .map_err(|e: Box<dyn std::error::Error + Send + Sync>| e)?;

    let arr = parsed["translations"]
        .as_array()
        .or_else(|| parsed.as_array())
        .ok_or("模型返回的批量译文缺少 translations 数组")?;

    let mut out: Vec<Option<String>> = vec![None; expected];
    for (pos, entry) in arr.iter().enumerate() {
        if let Some(s) = entry.as_str() {
            if pos < expected && !s.trim().is_empty() {
                out[pos] = Some(s.trim().to_string());
            }
        } else if let Some(obj) = entry.as_object() {
            let idx = obj
                .get("i")
                .and_then(V::as_u64)
                .map(|n| n as usize)
                .unwrap_or(pos);
            let text = obj
                .get("text")
                .or_else(|| obj.get("translated"))
                .and_then(V::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if idx < expected {
                if let Some(t) = text {
                    out[idx] = Some(t.to_string());
                }
            }
        }
    }

    let mut results = Vec::with_capacity(expected);
    for (idx, slot) in out.into_iter().enumerate() {
        let Some(t) = slot else {
            return Err(format!("模型批量译文缺失第 {} 段，未写入缓存", idx + 1).into());
        };
        results.push(t);
    }
    Ok(results)
}

fn call_openai_compat(
    cfg: &TranslationConfig,
    api_key: &str,
    target_lang: &str,
    context_title: &str,
    glossary: &str,
    timeout_ms: u64,
    items: &[(&str, &str)],
) -> Result<Vec<String>> {
    let url = chat_completions_url(&cfg.base_url)?;
    let host = parse_endpoint_host(&cfg.base_url)?;
    let lang_name = lang_display_name(target_lang);

    let mut sys = if items.len() == 1 {
        format!(
            "你是专业学术与文学翻译助手。请将用户提供的原文准确、自然、忠实地翻译为{lang_name}（{target_lang}）。仅输出译文正文，不要添加解释、引号或前缀。"
        )
    } else {
        format!(
            "你是专业学术与文学翻译助手。请将用户提供的 JSON 数组中每一段 text 准确、自然、忠实地翻译为{lang_name}（{target_lang}）。严格仅输出 JSON 对象 {{\"translations\":[{{\"i\":0,\"text\":\"...\"}},...]}}，保持索引 i 与段数完全一致，不要输出任何额外文字。"
        )
    };
    if !context_title.trim().is_empty() {
        sys.push_str("\n当前阅读上下文：");
        sys.push_str(context_title.trim());
    }
    if !cfg.system_prompt.trim().is_empty() {
        sys.push_str("\n补充要求/术语表：");
        sys.push_str(cfg.system_prompt.trim());
    }
    if !glossary.trim().is_empty() {
        sys.push_str("\n本次术语参考：");
        sys.push_str(glossary.trim());
    }

    let user_msg = if items.len() == 1 {
        items[0].1.to_string()
    } else {
        let payload: Vec<V> = items
            .iter()
            .enumerate()
            .map(|(i, (_, text))| json!({"i": i, "text": text}))
            .collect();
        serde_json::to_string(&payload)?
    };

    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10).min(Duration::from_millis(timeout_ms)))
        .timeout(Duration::from_millis(timeout_ms))
        .build()?;

    let mut disable_thinking = true;
    let backoffs = [600u64, 1500u64];
    let mut attempt = 0usize;
    let raw = loop {
        let body = build_request_body(&host, &cfg.model, &sys, &user_msg, disable_thinking);
        let mut req_builder = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("User-Agent", "StudyReader/1.1");
        if !api_key.trim().is_empty() {
            req_builder = req_builder.header("Authorization", format!("Bearer {}", api_key.trim()));
        }

        match req_builder.body(body.to_string()).send() {
            Ok(resp) => {
                let status = resp.status();
                let mut buf = Vec::new();
                if let Err(e) = resp.take(MAX_RESPONSE_BYTES + 1).read_to_end(&mut buf) {
                    if attempt < backoffs.len() {
                        std::thread::sleep(Duration::from_millis(backoffs[attempt]));
                        attempt += 1;
                        continue;
                    }
                    return Err(format!("读取翻译响应中断：{e}").into());
                }
                if buf.len() as u64 > MAX_RESPONSE_BYTES {
                    return Err("翻译接口响应体超过 2 MiB 上限，已拦截".into());
                }
                if status.is_success() {
                    break buf;
                }
                let code = status.as_u16();
                let snippet = String::from_utf8_lossy(&buf);
                let brief: String = snippet.chars().take(180).collect();
                // If an upstream rejects the optional `thinking` field with 400, retry once without it.
                if code == 400 && disable_thinking && is_deepseek_host(&host) && snippet.to_ascii_lowercase().contains("thinking") {
                    disable_thinking = false;
                    continue;
                }
                if matches!(code, 429 | 500 | 502 | 503 | 504) && attempt < backoffs.len() {
                    std::thread::sleep(Duration::from_millis(backoffs[attempt]));
                    attempt += 1;
                    continue;
                }
                return Err(format!("翻译接口返回 HTTP {}：{}", code, brief.trim()).into());
            }
            Err(e) => {
                if e.is_timeout() {
                    return Err(format!(
                        "翻译请求超时（{} ms），请检查网络或尝试减小单批字符数 / 增大高级选项中的超时时间",
                        timeout_ms
                    )
                    .into());
                }
                if attempt < backoffs.len() {
                    std::thread::sleep(Duration::from_millis(backoffs[attempt]));
                    attempt += 1;
                    continue;
                }
                return Err(format!("无法连接翻译接口：{e}").into());
            }
        }
    };

    let parsed: V = serde_json::from_slice(&raw)
        .map_err(|e| format!("翻译接口返回的不是有效 JSON：{e}"))?;
    let content = parsed["choices"][0]["message"]["content"]
        .as_str()
        .ok_or("翻译接口响应缺少 choices[0].message.content")?;

    parse_batch_translations(content, items.len())
}

fn handle_translate_batch(profile: &Path, db: &Path, req: &V) -> Result<V> {
    let cfg = load_config(profile);
    let secrets = load_secrets(profile);
    let host = parse_endpoint_host(&cfg.base_url)?;
    let is_local = is_local_host(&host);

    let raw_items = req["items"]
        .as_array()
        .ok_or("翻译请求缺少 items 数组")?;
    if raw_items.is_empty() || raw_items.len() > MAX_BATCH_ITEMS {
        return Err(format!("单次翻译段数需在 1–{MAX_BATCH_ITEMS} 之间").into());
    }

    let mut items: Vec<(String, String)> = Vec::with_capacity(raw_items.len());
    let mut total_chars = 0usize;
    for entry in raw_items {
        let hash = entry["hash"].as_str().unwrap_or("").trim();
        let text = entry["text"].as_str().unwrap_or("").trim();
        if hash.is_empty() || text.is_empty() {
            return Err("翻译条目缺少 hash 或 text".into());
        }
        total_chars += text.chars().count();
        if total_chars > MAX_INPUT_CHARS {
            return Err("单次翻译总字数超出上限".into());
        }
        items.push((hash.to_string(), text.to_string()));
    }

    let target_lang = req["target_lang"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.target_lang)
        .to_string();
    let chapter_id = req["chapter_id"].as_str().unwrap_or("").trim().to_string();
    let use_cache = req["use_cache"].as_bool().unwrap_or(true);
    let force = req["force"].as_bool().unwrap_or(false);
    let context_title = req["context_title"].as_str().unwrap_or("");
    let glossary = req["glossary"].as_str().unwrap_or("");
    let timeout_ms = req["timeout_ms"]
        .as_u64()
        .map(|v| v.clamp(200, 180_000))
        .unwrap_or(cfg.timeout_ms);

    // 1. Check SQLite cache (short-lived connection, closed before any network call).
    let mut cached_map: HashMap<String, String> = HashMap::new();
    if !chapter_id.is_empty() && use_cache && !force {
        let conn = store::readonly(db)?;
        let mut stmt = conn.prepare(
            "SELECT translated FROM translation_cache \
             WHERE chapter_id=?1 AND para_hash=?2 AND target_lang=?3 AND provider_id=?4 AND model=?5",
        )?;
        for (hash, _) in &items {
            if let Ok(tr) = stmt.query_row(
                params![&chapter_id, hash, &target_lang, &cfg.provider_id, &cfg.model],
                |r| r.get::<_, String>(0),
            ) {
                cached_map.insert(hash.clone(), tr);
            }
        }
    }

    // 2. Deduplicate uncached items while keeping deterministic order.
    let mut missing: Vec<(&str, &str)> = Vec::new();
    let mut seen_missing = std::collections::HashSet::new();
    for (hash, text) in &items {
        if !cached_map.contains_key(hash) && seen_missing.insert(hash.as_str()) {
            missing.push((hash.as_str(), text.as_str()));
        }
    }

    // 3. Call upstream HTTP endpoint if anything missed cache (lock-free).
    let mut fresh_map: HashMap<String, String> = HashMap::new();
    if !missing.is_empty() {
        let translated = call_openai_compat(
            &cfg,
            &secrets.api_key,
            &target_lang,
            context_title,
            glossary,
            timeout_ms,
            &missing,
        )?;
        for ((hash, _), tr) in missing.iter().zip(translated.into_iter()) {
            fresh_map.insert((*hash).to_string(), tr);
        }

        // 4. Persist newly translated items into SQLite cache when chapter_id is given.
        if !chapter_id.is_empty() && use_cache {
            let mut conn = store::open_rw(db)?;
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let ts = store::now() as i64;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO translation_cache(chapter_id,para_hash,target_lang,provider_id,model,translated,created_at) \
                     VALUES(?1,?2,?3,?4,?5,?6,?7) \
                     ON CONFLICT(chapter_id,para_hash,target_lang,provider_id,model) \
                     DO UPDATE SET translated=excluded.translated,created_at=excluded.created_at",
                )?;
                for (hash, tr) in &fresh_map {
                    stmt.execute(params![
                        &chapter_id,
                        hash,
                        &target_lang,
                        &cfg.provider_id,
                        &cfg.model,
                        tr,
                        ts
                    ])?;
                }
            }
            tx.commit()?;
        }
    }

    let out_items: Vec<V> = items
        .iter()
        .map(|(hash, _)| {
            if let Some(tr) = cached_map.get(hash) {
                json!({"hash": hash, "translated": tr, "cached": true, "model": cfg.model})
            } else {
                let tr = fresh_map.get(hash).cloned().unwrap_or_default();
                json!({"hash": hash, "translated": tr, "cached": false, "model": cfg.model})
            }
        })
        .collect();

    Ok(json!({
        "provider_id": cfg.provider_id,
        "model": cfg.model,
        "target_lang": target_lang,
        "is_local": is_local,
        "items": out_items
    }))
}

fn handle_cache_get(profile: &Path, db: &Path, req: &V) -> Result<V> {
    let cfg = load_config(profile);
    let chapter_id = req["chapter_id"].as_str().unwrap_or("").trim();
    if chapter_id.is_empty() {
        return Err("缺少 chapter_id".into());
    }
    let target_lang = req["target_lang"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.target_lang);
    let provider_id = req["provider_id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.provider_id);
    let model = req["model"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.model);

    let hashes = req["hashes"].as_array().ok_or("缺少 hashes 数组")?;
    let conn = store::readonly(db)?;
    let mut stmt = conn.prepare(
        "SELECT translated FROM translation_cache \
         WHERE chapter_id=?1 AND para_hash=?2 AND target_lang=?3 AND provider_id=?4 AND model=?5",
    )?;
    let mut hits = Map::new();
    for h in hashes {
        if let Some(hash) = h.as_str() {
            if let Ok(tr) = stmt.query_row(
                params![chapter_id, hash, target_lang, provider_id, model],
                |r| r.get::<_, String>(0),
            ) {
                hits.insert(hash.to_string(), V::String(tr));
            }
        }
    }
    Ok(json!({
        "provider_id": provider_id,
        "model": model,
        "target_lang": target_lang,
        "hits": V::Object(hits)
    }))
}

fn handle_cache_clear(db: &Path, req: &V) -> Result<V> {
    let mut conn = store::open_rw(db)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let deleted: usize = if let Some(cid) = req["chapter_id"].as_str().filter(|s| !s.is_empty()) {
        tx.execute("DELETE FROM translation_cache WHERE chapter_id=?1", [cid])?
    } else if let Some(ids) = req["chapter_ids"].as_array().filter(|a| !a.is_empty()) {
        let mut count = 0usize;
        let mut stmt = tx.prepare("DELETE FROM translation_cache WHERE chapter_id=?1")?;
        for id in ids {
            if let Some(cid) = id.as_str() {
                count += stmt.execute([cid])?;
            }
        }
        count
    } else if let Some(slug) = req["book_slug"].as_str().filter(|s| !s.is_empty()) {
        let prefix = format!("{slug}_%");
        tx.execute(
            "DELETE FROM translation_cache WHERE chapter_id IN (SELECT id FROM chapters WHERE book=?1) OR chapter_id LIKE ?2",
            params![slug, prefix],
        )?
    } else {
        tx.execute("DELETE FROM translation_cache", [])?
    };
    tx.commit()?;
    Ok(json!({"deleted": deleted}))
}

fn handle_cache_stats(db: &Path) -> Result<V> {
    let conn = store::readonly(db)?;
    let (total_entries, chapters, bytes): (i64, i64, i64) = conn.query_row(
        "SELECT count(*), count(distinct chapter_id), coalesce(sum(length(translated)), 0) FROM translation_cache",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(json!({
        "total_entries": total_entries,
        "chapters": chapters,
        "bytes": bytes
    }))
}

fn valid_plugin_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn handle_plugin_storage(db: &Path, op: &str, req: &V) -> Result<V> {
    let plugin_id = req["plugin_id"].as_str().unwrap_or("");
    let ns = req["ns"].as_str().unwrap_or("");
    let key = req["key"].as_str().unwrap_or("");
    if !valid_plugin_id(plugin_id) || ns.is_empty() || ns.len() > 64 || key.is_empty() || key.len() > 128 {
        return Err("插件存储参数无效".into());
    }
    match op {
        "plugin_storage_get" => {
            let conn = store::readonly(db)?;
            let val: Option<String> = conn
                .query_row(
                    "SELECT value FROM plugin_storage WHERE plugin_id=?1 AND ns=?2 AND key=?3",
                    params![plugin_id, ns, key],
                    |r| r.get(0),
                )
                .ok();
            Ok(json!({"value": val}))
        }
        "plugin_storage_set" => {
            let value = req["value"].as_str().ok_or("插件存储 value 必须是字符串")?;
            if value.len() > 512 * 1024 {
                return Err("单条插件存储超过 512 KiB 上限".into());
            }
            let conn = store::open_rw(db)?;
            conn.execute(
                "INSERT INTO plugin_storage(plugin_id,ns,key,value,updated_at) VALUES(?1,?2,?3,?4,?5) \
                 ON CONFLICT(plugin_id,ns,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                params![plugin_id, ns, key, value, store::now() as i64],
            )?;
            Ok(json!({"ok": true}))
        }
        "plugin_storage_delete" => {
            let conn = store::open_rw(db)?;
            let deleted = conn.execute(
                "DELETE FROM plugin_storage WHERE plugin_id=?1 AND ns=?2 AND key=?3",
                params![plugin_id, ns, key],
            )?;
            Ok(json!({"deleted": deleted}))
        }
        _ => Err("不支持的插件存储操作".into()),
    }
}

/// Strictly restricted dispatcher for the plugin/translation IPC channel.
/// Never exposes core destructive `study` operations (delete_book, restore, import_portable, etc.).
pub fn dispatch(profile: &Path, db: &Path, req: &V) -> Result<V> {
    let op = req["op"].as_str().ok_or("插件请求缺少 op")?;
    match op {
        "translate_config_get" => handle_config_get(profile),
        "translate_config_set" => handle_config_set(profile, req),
        "translate_batch" => handle_translate_batch(profile, db, req),
        "translate_cache_get" => handle_cache_get(profile, db, req),
        "translate_cache_clear" => handle_cache_clear(db, req),
        "translate_cache_stats" => handle_cache_stats(db),
        "plugin_storage_get" | "plugin_storage_set" | "plugin_storage_delete" => {
            handle_plugin_storage(db, op, req)
        }
        _ => Err(format!("插件通道不允许的操作：{op}").into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;
    use serde_json::json;
    use std::{
        fs,
        io::{Read, Write},
        net::TcpListener,
        path::PathBuf,
        sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        },
        thread,
        time::Duration,
    };

    fn make_env() -> Result<(PathBuf, PathBuf, PathBuf)> {
        let root = std::env::temp_dir().join(format!("rfa-tr-{}", store::key()));
        fs::create_dir_all(root.join("vault"))?;
        let profile = root.join("profile");
        let db = store::initialize(&root, &profile)?;
        Ok((root, profile, db))
    }

    fn spawn_mock_openai(
        status: u16,
        body: Vec<u8>,
        delay_ms: u64,
        max_reqs: usize,
    ) -> (String, Arc<AtomicUsize>, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = hits.clone();
        let handle = thread::spawn(move || {
            for _ in 0..max_reqs {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut req_buf = [0u8; 8192];
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let _ = stream.read(&mut req_buf);
                hits_clone.fetch_add(1, Ordering::SeqCst);
                if delay_ms > 0 {
                    thread::sleep(Duration::from_millis(delay_ms));
                }
                let reason = match status {
                    200 => "OK",
                    401 => "Unauthorized",
                    _ => "Error",
                };
                let header = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        (format!("http://127.0.0.1:{}/v1", addr.port()), hits, handle)
    }

    #[test]
    fn config_and_secrets_are_isolated() -> Result<()> {
        let (root, profile, db) = make_env()?;
        let secret = format!("sk-unit-secret-{}", store::key());
        let saved = dispatch(
            &profile,
            &db,
            &json!({
                "op": "translate_config_set",
                "base_url": "http://127.0.0.1:11434/v1",
                "model": "qwen2.5:7b",
                "target_lang": "zh-CN",
                "api_key": secret
            }),
        )?;
        assert_eq!(saved["has_api_key"], json!(true));
        assert_eq!(saved["is_local"], json!(true));
        assert!(!saved.to_string().contains(&secret));

        let got = dispatch(&profile, &db, &json!({"op": "translate_config_get"}))?;
        assert_eq!(got["has_api_key"], json!(true));
        assert_eq!(got["config"]["model"], json!("qwen2.5:7b"));
        assert!(!got.to_string().contains(&secret));

        let cfg_raw = fs::read_to_string(profile.join("data/translation-config.json"))?;
        assert!(!cfg_raw.contains(&secret));
        let sec_raw = fs::read_to_string(profile.join("local-secrets.json"))?;
        assert!(sec_raw.contains(&secret));

        let cleared = dispatch(
            &profile,
            &db,
            &json!({"op": "translate_config_set", "clear_api_key": true}),
        )?;
        assert_eq!(cleared["has_api_key"], json!(false));
        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn batch_translation_caches_in_sqlite_and_serves_offline() -> Result<()> {
        let (root, profile, db) = make_env()?;
        let payload = json!({
            "choices": [{
                "message": {
                    "content": "{\"translations\":[{\"i\":0,\"text\":\"你好世界\"},{\"i\":1,\"text\":\"第二段\"}]}"
                }
            }]
        })
        .to_string()
        .into_bytes();
        let (base_url, hits, handle) = spawn_mock_openai(200, payload, 0, 1);

        dispatch(
            &profile,
            &db,
            &json!({
                "op": "translate_config_set",
                "base_url": base_url,
                "model": "mock-model",
                "target_lang": "zh-CN",
                "api_key": "sk-mock"
            }),
        )?;

        let req = json!({
            "op": "translate_batch",
            "chapter_id": "v1_ch1",
            "items": [
                {"hash": "h1", "text": "Hello world"},
                {"hash": "h2", "text": "Second paragraph"}
            ]
        });
        let first = dispatch(&profile, &db, &req)?;
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(first["items"][0]["translated"], json!("你好世界"));
        assert_eq!(first["items"][0]["cached"], json!(false));
        assert_eq!(first["items"][1]["translated"], json!("第二段"));
        let _ = handle.join();

        // Mock server is now closed — second call MUST succeed offline from SQLite cache.
        let second = dispatch(&profile, &db, &req)?;
        assert_eq!(second["items"][0]["translated"], json!("你好世界"));
        assert_eq!(second["items"][0]["cached"], json!(true));
        assert_eq!(second["items"][1]["translated"], json!("第二段"));
        assert_eq!(second["items"][1]["cached"], json!(true));

        let cache_get = dispatch(
            &profile,
            &db,
            &json!({"op": "translate_cache_get", "chapter_id": "v1_ch1", "hashes": ["h1", "h2", "missing"]}),
        )?;
        assert_eq!(cache_get["hits"]["h1"], json!("你好世界"));
        assert_eq!(cache_get["hits"]["h2"], json!("第二段"));
        assert!(cache_get["hits"].get("missing").is_none());

        let stats = dispatch(&profile, &db, &json!({"op": "translate_cache_stats"}))?;
        assert_eq!(stats["total_entries"], json!(2));
        assert_eq!(stats["chapters"], json!(1));

        let cleared = dispatch(
            &profile,
            &db,
            &json!({"op": "translate_cache_clear", "chapter_id": "v1_ch1"}),
        )?;
        assert_eq!(cleared["deleted"], json!(2));
        let stats_after = dispatch(&profile, &db, &json!({"op": "translate_cache_stats"}))?;
        assert_eq!(stats_after["total_entries"], json!(0));

        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn rejects_oversized_response_timeout_and_http_error() -> Result<()> {
        let (root, profile, db) = make_env()?;

        // 1. Oversized (> 2 MiB)
        let big = vec![b'a'; 2 * 1024 * 1024 + 128];
        let (url_big, _, h_big) = spawn_mock_openai(200, big, 0, 1);
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":url_big,"model":"m"}))?;
        let err_big = dispatch(&profile, &db, &json!({"op":"translate_batch","items":[{"hash":"hb","text":"hi"}]}))
            .unwrap_err()
            .to_string();
        assert!(err_big.contains("2 MiB"), "unexpected big err: {err_big}");
        let _ = h_big.join();

        // 2. HTTP 401
        let (url_401, _, h_401) = spawn_mock_openai(401, b"{\"error\":\"bad key\"}".to_vec(), 0, 1);
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":url_401,"model":"m"}))?;
        let err_401 = dispatch(&profile, &db, &json!({"op":"translate_batch","chapter_id":"c401","items":[{"hash":"h4","text":"hi"}]}))
            .unwrap_err()
            .to_string();
        assert!(err_401.contains("401"), "unexpected 401 err: {err_401}");
        let _ = h_401.join();

        // 3. Timeout
        let (url_slow, _, h_slow) = spawn_mock_openai(200, b"{}".to_vec(), 900, 1);
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":url_slow,"model":"m"}))?;
        let err_slow = dispatch(&profile, &db, &json!({"op":"translate_batch","timeout_ms":200,"items":[{"hash":"hs","text":"hi"}]}))
            .unwrap_err()
            .to_string();
        assert!(!err_slow.is_empty());
        let _ = h_slow.join();

        // 4. Single-item plain text fallback succeeds; malformed multi-item fails cleanly
        let plain_body = json!({"choices":[{"message":{"content":"纯净译文"}}]}).to_string().into_bytes();
        let (url_ok, _, h_ok) = spawn_mock_openai(200, plain_body, 0, 1);
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":url_ok,"model":"m"}))?;
        let single = dispatch(&profile, &db, &json!({"op":"translate_batch","items":[{"hash":"s1","text":"Plain"}]}))?;
        assert_eq!(single["items"][0]["translated"], json!("纯净译文"));
        let _ = h_ok.join();

        let bad_multi = json!({"choices":[{"message":{"content":"not json at all"}}]}).to_string().into_bytes();
        let (url_bad, _, h_bad) = spawn_mock_openai(200, bad_multi, 0, 1);
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":url_bad,"model":"m"}))?;
        assert!(dispatch(
            &profile,
            &db,
            &json!({"op":"translate_batch","chapter_id":"cbad","items":[{"hash":"m1","text":"A"},{"hash":"m2","text":"B"}]})
        ).is_err());
        let _ = h_bad.join();
        let stats = dispatch(&profile, &db, &json!({"op":"translate_cache_stats"}))?;
        assert_eq!(stats["total_entries"], json!(0));

        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn plugin_storage_isolates_namespaces_and_validates_id() -> Result<()> {
        let (root, profile, db) = make_env()?;
        dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_set","plugin_id":"translator","ns":"prefs","key":"k","value":"v1"}),
        )?;
        dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_set","plugin_id":"other","ns":"prefs","key":"k","value":"v2"}),
        )?;
        let a = dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_get","plugin_id":"translator","ns":"prefs","key":"k"}),
        )?;
        let b = dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_get","plugin_id":"other","ns":"prefs","key":"k"}),
        )?;
        assert_eq!(a["value"], json!("v1"));
        assert_eq!(b["value"], json!("v2"));
        dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_delete","plugin_id":"translator","ns":"prefs","key":"k"}),
        )?;
        let gone = dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_get","plugin_id":"translator","ns":"prefs","key":"k"}),
        )?;
        assert!(gone["value"].is_null());
        assert!(dispatch(
            &profile,
            &db,
            &json!({"op":"plugin_storage_get","plugin_id":"../evil","ns":"prefs","key":"k"}),
        ).is_err());
        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn rejects_disallowed_ops_on_plugin_channel() -> Result<()> {
        let (root, profile, db) = make_env()?;
        for forbidden in ["delete_book", "restore", "import_portable", "save"] {
            assert!(dispatch(&profile, &db, &json!({"op": forbidden})).is_err());
        }
        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn rejects_malformed_urls_and_handles_clear_key_failure() -> Result<()> {
        assert!(parse_endpoint_host("http://[::1]evil.com/v1").is_err());
        assert!(parse_endpoint_host("http://127.0.0.1\\@evil.com/v1").is_err());
        assert!(parse_endpoint_host("ftp://127.0.0.1/v1").is_err());
        assert_eq!(
            chat_completions_url("https://api.example.com/v1?api-version=2024")?,
            "https://api.example.com/v1/chat/completions?api-version=2024"
        );

        let (root, profile, db) = make_env()?;
        let blocker = profile.join("local-secrets.json");
        fs::create_dir_all(blocker.join("nested"))?;
        assert!(
            dispatch(&profile, &db, &json!({"op": "translate_config_set", "clear_api_key": true})).is_err(),
            "clear_api_key must propagate removal failure instead of silently succeeding"
        );
        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn retries_transient_http_500_and_succeeds() -> Result<()> {
        let (root, profile, db) = make_env()?;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_bg = hits.clone();
        let handle = thread::spawn(move || {
            for attempt in 0..2 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut buf = [0u8; 8192];
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let _ = stream.read(&mut buf);
                hits_bg.fetch_add(1, Ordering::SeqCst);
                let (status, reason, body) = if attempt == 0 {
                    (500, "Internal Server Error", r#"{"error":{"message":"Internal Server Error"}}"#.to_string())
                } else {
                    (200, "OK", json!({"choices":[{"message":{"content":"重试成功译文"}}]}).to_string())
                };
                let resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });
        let base_url = format!("http://127.0.0.1:{}/v1", addr.port());
        dispatch(&profile, &db, &json!({"op":"translate_config_set","base_url":base_url,"model":"m"}))?;
        let res = dispatch(&profile, &db, &json!({"op":"translate_batch","items":[{"hash":"r1","text":"Retry me"}]}))?;
        assert_eq!(hits.load(Ordering::SeqCst), 2);
        assert_eq!(res["items"][0]["translated"], json!("重试成功译文"));
        let _ = handle.join();
        let _ = fs::remove_dir_all(&root);
        Ok(())
    }

    #[test]
    fn deepseek_non_reasoner_disables_thinking_in_payload() {
        let ds_flash = build_request_body("api.deepseek.com", "deepseek-flash", "sys", "user", true);
        assert_eq!(ds_flash["thinking"]["type"], json!("disabled"));
        let ds_reasoner = build_request_body("api.deepseek.com", "deepseek-reasoner", "sys", "user", true);
        assert!(ds_reasoner.get("thinking").is_none());
        let openai = build_request_body("api.openai.com", "gpt-4o-mini", "sys", "user", true);
        assert!(openai.get("thinking").is_none());
    }
}
