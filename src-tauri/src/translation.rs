use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager};

const CREDENTIALS_FILE: &str = "translation-credentials.json";
mod storage;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationPreferences {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_target_language")]
    pub target_language: String,
    #[serde(default)]
    pub ai_base_url: String,
    #[serde(default)]
    pub ai_model: String,
    #[serde(default)]
    pub microsoft_region: String,
}
fn default_provider() -> String {
    "ai".into()
}
fn default_target_language() -> String {
    "zh-CN".into()
}
impl Default for TranslationPreferences {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: default_provider(),
            target_language: default_target_language(),
            ai_base_url: String::new(),
            ai_model: String::new(),
            microsoft_region: String::new(),
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TranslationRequest {
    pub content: String,
    pub provider: String,
    #[serde(default)]
    pub target_language: String,
    pub segments: Vec<Segment>,
}
#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct Segment {
    pub id: String,
    pub text: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationResponse {
    pub segments: Vec<Segment>,
    pub provider: String,
    pub cached: bool,
}

fn credentials_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join(CREDENTIALS_FILE))
}

fn language(target: &str) -> Result<&'static str, String> {
    match target {
        "zh-CN" => Ok("Simplified Chinese"),
        "zh-TW" => Ok("Traditional Chinese"),
        "en" => Ok("English"),
        _ => Err("Unsupported target language.".into()),
    }
}
fn normalize(config: &mut TranslationPreferences) -> Result<(), String> {
    config.ai_model = config.ai_model.trim().to_owned();
    config.ai_base_url = config.ai_base_url.trim().trim_end_matches('/').to_owned();
    language(&config.target_language)?;
    if config.provider != "ai" || config.ai_model.is_empty() {
        return Err("Configure the AI translation URL and model first.".into());
    }
    let url = reqwest::Url::parse(&config.ai_base_url).map_err(|_| "Invalid service URL.")?;
    if !url.has_host()
        || !(url.scheme() == "https"
            || url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().ends_with("/chat/completions")
    {
        return Err("Invalid service URL.".into());
    }
    Ok(())
}
fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())
}
fn validate(request: &TranslationRequest) -> Result<(), String> {
    if language(&request.target_language).is_err()
        || !matches!(request.provider.as_str(), "google" | "microsoft" | "ai")
    {
        return Err("Unsupported translation configuration.".into());
    }
    if request.content.len() > 2 * 1024 * 1024
        || request.segments.len() > 2000
        || request
            .segments
            .iter()
            .any(|s| s.id.len() > 80 || s.text.len() > 12_000)
    {
        return Err("Skill document is too large to translate.".into());
    }
    Ok(())
}
fn response_error(response: reqwest::blocking::Response) -> String {
    format!("Translation service returned {}.", response.status())
}
fn placeholders(text: &str) -> Vec<&str> {
    let mut ids: Vec<_> = text
        .split("__SKILLS_SPACE_KEEP_")
        .skip(1)
        .filter_map(|part| part.split_once("__").map(|(id, _)| id))
        .collect();
    ids.sort_unstable();
    ids
}
fn validate_result(source: &[Segment], translated: &[Segment]) -> Result<(), String> {
    if source.len() != translated.len()
        || source.iter().zip(translated).any(|(a, b)| {
            a.id != b.id
                || b.text.len() > 24_000
                || placeholders(&a.text) != placeholders(&b.text)
                || (!a.text.trim().is_empty() && b.text.trim().is_empty())
        })
    {
        return Err("Translation service returned an invalid segment response.".into());
    }
    Ok(())
}
fn cache_path(
    app: &AppHandle,
    config: &TranslationPreferences,
    request: &TranslationRequest,
) -> Option<std::path::PathBuf> {
    let directory = app.path().app_cache_dir().ok()?.join("translations");
    let mut hash = Sha256::new();
    hash.update(request.content.as_bytes());
    hash.update(request.provider.as_bytes());
    hash.update(request.target_language.as_bytes());
    hash.update(
        serde_json::to_vec(&(&config.ai_base_url, &config.ai_model, &request.segments)).ok()?,
    );
    let name = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Some(directory.join(format!("{name}.json")))
}

fn google(request: &TranslationRequest, key: &str) -> Result<Vec<Segment>, String> {
    #[derive(Serialize)]
    struct Body<'a> {
        q: Vec<&'a str>,
        target: &'a str,
        format: &'a str,
    }
    #[derive(Deserialize)]
    struct Reply {
        data: Data,
    }
    #[derive(Deserialize)]
    struct Data {
        translations: Vec<Item>,
    }
    #[derive(Deserialize)]
    struct Item {
        #[serde(rename = "translatedText")]
        translated_text: String,
    }
    let c = client()?;
    let body = Body {
        q: request.segments.iter().map(|s| s.text.as_str()).collect(),
        target: "zh-CN",
        format: "text",
    };
    let response = c
        .post("https://translation.googleapis.com/language/translate/v2")
        .query(&[("key", key)])
        .json(&body)
        .send()
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(response_error(response));
    }
    let reply: Reply = response
        .json()
        .map_err(|e| format!("Invalid Google translation response: {e}"))?;
    if reply.data.translations.len() != request.segments.len() {
        return Err("Google translation returned an incomplete response.".into());
    }
    Ok(request
        .segments
        .iter()
        .zip(reply.data.translations)
        .map(|(s, t)| Segment {
            id: s.id.clone(),
            text: t.translated_text,
        })
        .collect())
}
fn microsoft(
    app: &AppHandle,
    request: &TranslationRequest,
    key: &str,
) -> Result<Vec<Segment>, String> {
    #[derive(Serialize)]
    struct Item<'a> {
        text: &'a str,
    }
    #[derive(Deserialize)]
    struct Reply {
        translations: Vec<Translated>,
    }
    #[derive(Deserialize)]
    struct Translated {
        text: String,
    }
    let prefs = crate::preferences::read(app)?;
    let c = client()?;
    let body: Vec<_> = request
        .segments
        .iter()
        .map(|s| Item { text: &s.text })
        .collect();
    let mut builder = c
        .post("https://api.cognitive.microsofttranslator.com/translate")
        .query(&[("api-version", "3.0"), ("to", "zh-Hans")])
        .header("Ocp-Apim-Subscription-Key", key);
    if !prefs.translation.microsoft_region.trim().is_empty() {
        builder = builder.header(
            "Ocp-Apim-Subscription-Region",
            prefs.translation.microsoft_region.trim(),
        );
    }
    let response = builder.json(&body).send().map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(response_error(response));
    }
    let replies: Vec<Reply> = response
        .json()
        .map_err(|e| format!("Invalid Microsoft translation response: {e}"))?;
    if replies.len() != request.segments.len() || replies.iter().any(|r| r.translations.len() != 1)
    {
        return Err("Microsoft translation returned an incomplete response.".into());
    }
    Ok(request
        .segments
        .iter()
        .zip(replies)
        .map(|(s, r)| Segment {
            id: s.id.clone(),
            text: r.translations[0].text.clone(),
        })
        .collect())
}
fn ai(
    config: &TranslationPreferences,
    request: &TranslationRequest,
    key: &str,
) -> Result<Vec<Segment>, String> {
    #[derive(Serialize)]
    struct Message<'a> {
        role: &'a str,
        content: String,
    }
    #[derive(Serialize)]
    struct Body<'a> {
        model: &'a str,
        messages: Vec<Message<'a>>,
        temperature: f32,
    }
    #[derive(Deserialize)]
    struct Reply {
        choices: Vec<Choice>,
    }
    #[derive(Deserialize)]
    struct Choice {
        message: MessageReply,
    }
    #[derive(Deserialize)]
    struct MessageReply {
        content: String,
    }
    let target = language(&request.target_language)?;
    let endpoint = format!("{}/chat/completions", config.ai_base_url);
    let prompt = serde_json::to_string(&request.segments).map_err(|e| e.to_string())?;
    let body = Body { model: &config.ai_model, temperature: 0.1, messages: vec![Message { role: "system", content: format!("Translate each segment to {target}. Return only a JSON array with the same id and translated text. Preserve code, paths, URLs and placeholders.") }, Message { role: "user", content: prompt }] };
    let response = client()?
        .post(endpoint)
        .bearer_auth(key)
        .json(&body)
        .send()
        .map_err(|e| {
            if e.is_timeout() {
                "Translation timeout."
            } else {
                "Service unreachable."
            }
        })?;
    if !response.status().is_success() {
        return Err(response_error(response));
    }
    let reply: Reply = response
        .json()
        .map_err(|e| format!("Invalid AI translation response: {e}"))?;
    let text = reply
        .choices
        .first()
        .ok_or("AI translation returned no content.")?
        .message
        .content
        .trim();
    let text = text
        .strip_prefix("```json")
        .and_then(|value| value.strip_suffix("```"))
        .or_else(|| {
            text.strip_prefix("```")
                .and_then(|value| value.strip_suffix("```"))
        })
        .map(str::trim)
        .unwrap_or(text);
    serde_json::from_str(text)
        .map_err(|e| format!("AI translation returned invalid segment JSON: {e}"))
}

#[tauri::command]
pub async fn translation_save(
    app: AppHandle,
    config: TranslationPreferences,
    key: Option<String>,
    clear: bool,
) -> Result<crate::preferences::Preferences, String> {
    tauri::async_runtime::spawn_blocking(move || storage::save(app, config, key, clear))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn translation_has_credential(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || storage::has(&app))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn translation_test(
    app: AppHandle,
    config: TranslationPreferences,
    key: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (config, key) = storage::resolve(&app, Some(config), key)?;
        let text = if config.target_language == "en" {
            "早上好"
        } else {
            "Good morning"
        };
        let request = TranslationRequest {
            content: text.into(),
            provider: "ai".into(),
            target_language: config.target_language.clone(),
            segments: vec![Segment {
                id: "test".into(),
                text: text.into(),
            }],
        };
        let output = ai(&config, &request, &key)?;
        validate_result(&request.segments, &output)?;
        if output[0].text.trim() == text {
            return Err("Invalid AI translation response.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn translate_skill_segments(
    app: AppHandle,
    mut request: TranslationRequest,
) -> Result<TranslationResponse, String> {
    let provider = request.provider.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if provider != "ai" {
            return Err("Translation provider disabled.".into());
        }
        let (config, key) = storage::resolve(&app, None, None)?;
        request.target_language = config.target_language.clone();
        validate(&request)?;
        let cache = cache_path(&app, &config, &request);
        if let Some(path) = &cache {
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(segments) = serde_json::from_slice::<Vec<Segment>>(&bytes) {
                    if validate_result(&request.segments, &segments).is_ok() {
                        return Ok(TranslationResponse {
                            segments,
                            provider,
                            cached: true,
                        });
                    }
                }
            }
        }

        let mut segments = Vec::with_capacity(request.segments.len());
        for chunk in request.segments.chunks(50) {
            let batch = TranslationRequest {
                segments: chunk.to_vec(),
                ..request.clone()
            };
            let translated = match provider.as_str() {
                "google" => google(&batch, &key)?,
                "microsoft" => microsoft(&app, &batch, &key)?,
                "ai" => ai(&config, &batch, &key)?,
                _ => unreachable!(),
            };
            validate_result(&batch.segments, &translated)?;
            segments.extend(translated);
        }
        if let Some(path) = cache {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(bytes) = serde_json::to_vec(&segments) {
                let temporary = path.with_extension("tmp");
                if fs::write(&temporary, bytes).is_ok() {
                    let _ = fs::rename(temporary, path);
                }
            }
        }
        Ok(TranslationResponse {
            segments,
            provider,
            cached: false,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_missing_or_repeated_placeholders() {
        let segment = |text: &str| Segment {
            id: "1".into(),
            text: text.into(),
        };
        let original = [segment("see __SKILLS_SPACE_KEEP_0__")];
        assert!(validate_result(&original, &[segment("查看")]).is_err());
        assert!(validate_result(
            &original,
            &[segment("__SKILLS_SPACE_KEEP_0__ __SKILLS_SPACE_KEEP_0__")]
        )
        .is_err());
        assert!(validate_result(&original, &[segment("查看 __SKILLS_SPACE_KEEP_0__")]).is_ok());
    }
    #[test]
    fn base_url_and_languages() {
        let mut config = TranslationPreferences {
            ai_model: "model".into(),
            ..Default::default()
        };
        for url in [
            "http://example.org",
            "https://example.org/chat/completions/",
            "https://example.org?q=test",
            "file:///tmp",
        ] {
            config.ai_base_url = url.into();
            assert!(normalize(&mut config).is_err());
        }
        for target in ["zh-CN", "zh-TW", "en"] {
            config.target_language = target.into();
            config.ai_base_url = "http://localhost:8000/v1/".into();
            normalize(&mut config).unwrap();
            assert_eq!(config.ai_base_url, "http://localhost:8000/v1");
        }
    }
    #[test]
    fn local_service_receives_the_selected_language_and_returns_segments() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let task = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut data = Vec::new();
            while !data.ends_with(b"}") {
                let mut buf = [0; 2048];
                let n = socket.read(&mut buf).unwrap();
                assert!(n > 0);
                data.extend_from_slice(&buf[..n]);
            }
            let text = String::from_utf8(data).unwrap();
            assert!(
                text.starts_with("POST /v1/chat/completions ")
                    && text.contains("Traditional Chinese")
            );
            let reply=serde_json::json!({"choices":[{"message":{"content":r#"[{"id":"test","text":"早安"}]"#}}]}).to_string();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply.len(),
                reply
            )
            .unwrap();
        });
        let config = TranslationPreferences {
            ai_base_url: base,
            ai_model: "model".into(),
            target_language: "zh-TW".into(),
            ..Default::default()
        };
        let request = TranslationRequest {
            target_language: "zh-TW".into(),
            provider: "ai".into(),
            content: "Morning".into(),
            segments: vec![Segment {
                id: "test".into(),
                text: "Morning".into(),
            }],
        };
        let result = ai(&config, &request, "fixture").unwrap();
        validate_result(&request.segments, &result).unwrap();
        assert_eq!(result[0].text, "早安");
        task.join().unwrap();
    }
}
