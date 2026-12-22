use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Manager};

const CREDENTIALS_FILE: &str = "translation-credentials.json";
static CREDENTIAL_CACHE: OnceLock<Mutex<Option<BTreeMap<String, String>>>> = OnceLock::new();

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
    "google".into()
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

fn read_credentials_file(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("Translation credentials file is invalid: {e}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn write_credentials_file(
    path: &Path,
    credentials: &BTreeMap<String, String>,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Translation credentials path is invalid.".to_owned())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("tmp");
    let bytes = serde_json::to_vec_pretty(credentials).map_err(|e| e.to_string())?;
    let mut options = fs::OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    fs::rename(temporary, path).map_err(|e| e.to_string())
}

fn credentials(app: &AppHandle) -> Result<BTreeMap<String, String>, String> {
    let cache = CREDENTIAL_CACHE.get_or_init(|| Mutex::new(None));
    {
        let cached = cache
            .lock()
            .map_err(|_| "Translation credentials cache is unavailable.")?;
        if let Some(credentials) = cached.as_ref() {
            return Ok(credentials.clone());
        }
    }
    let loaded = read_credentials_file(&credentials_path(app)?)?;
    let mut cached = cache
        .lock()
        .map_err(|_| "Translation credentials cache is unavailable.")?;
    if cached.is_none() {
        *cached = Some(loaded.clone());
    }
    Ok(cached.as_ref().cloned().unwrap_or(loaded))
}

fn credential(app: &AppHandle, provider: &str) -> Result<String, String> {
    let credentials = credentials(app)?;
    credentials
        .get(provider)
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .ok_or_else(|| {
            "Translation credential is unavailable: no saved translation credential was found."
                .to_owned()
        })
}
fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())
}
fn validate(request: &TranslationRequest) -> Result<(), String> {
    if request.target_language != "zh-CN"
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
fn validate_result(source: &[Segment], translated: &[Segment]) -> Result<(), String> {
    if source.len() != translated.len()
        || source
            .iter()
            .zip(translated)
            .any(|(a, b)| a.id != b.id || b.text.len() > 24_000)
    {
        return Err("Translation service returned an invalid segment response.".into());
    }
    Ok(())
}
fn cache_path(app: &AppHandle, request: &TranslationRequest) -> Option<std::path::PathBuf> {
    let directory = app.path().app_cache_dir().ok()?.join("translations");
    let mut hash = Sha256::new();
    hash.update(request.content.as_bytes());
    hash.update(request.provider.as_bytes());
    hash.update(request.target_language.as_bytes());
    if let Ok(prefs) = crate::preferences::read(app) {
        hash.update(prefs.translation.ai_base_url.as_bytes());
        hash.update(prefs.translation.ai_model.as_bytes());
        hash.update(prefs.translation.microsoft_region.as_bytes());
    }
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
fn ai(app: &AppHandle, request: &TranslationRequest, key: &str) -> Result<Vec<Segment>, String> {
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
    let prefs = crate::preferences::read(app)?;
    if prefs.translation.ai_base_url.trim().is_empty()
        || prefs.translation.ai_model.trim().is_empty()
    {
        return Err("Configure the AI translation URL and model first.".into());
    }
    let endpoint = format!(
        "{}/chat/completions",
        prefs.translation.ai_base_url.trim_end_matches('/')
    );
    let prompt = serde_json::to_string(&request.segments).map_err(|e| e.to_string())?;
    let body = Body { model: &prefs.translation.ai_model, temperature: 0.1, messages: vec![Message { role: "system", content: "Translate each segment to Simplified Chinese. Return only a JSON array with the same id and translated text. Preserve code, paths, URLs and placeholders.".into() }, Message { role: "user", content: prompt }] };
    let response = client()?
        .post(endpoint)
        .bearer_auth(key)
        .json(&body)
        .send()
        .map_err(|e| e.to_string())?;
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
pub fn translation_save_credential(
    app: AppHandle,
    provider: String,
    value: String,
) -> Result<(), String> {
    if !matches!(provider.as_str(), "google" | "microsoft" | "ai") || value.len() > 1000 {
        return Err("Invalid translation credential.".into());
    }
    let path = credentials_path(&app)?;
    let mut credentials = credentials(&app)?;
    credentials.insert(provider, value);
    write_credentials_file(&path, &credentials)?;
    let cache = CREDENTIAL_CACHE.get_or_init(|| Mutex::new(None));
    *cache
        .lock()
        .map_err(|_| "Translation credentials cache is unavailable.")? = Some(credentials);
    Ok(())
}

#[tauri::command]
pub fn translation_has_credential(app: AppHandle, provider: String) -> Result<bool, String> {
    if !matches!(provider.as_str(), "google" | "microsoft" | "ai") {
        return Err("Invalid translation provider.".into());
    }
    let credentials = credentials(&app)?;
    Ok(credentials
        .get(&provider)
        .is_some_and(|value| !value.trim().is_empty()))
}

#[tauri::command]
pub async fn translate_skill_segments(
    app: AppHandle,
    request: TranslationRequest,
) -> Result<TranslationResponse, String> {
    validate(&request)?;
    let provider = request.provider.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(path) = cache_path(&app, &request) {
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(segments) = serde_json::from_slice::<Vec<Segment>>(&bytes) {
                    return Ok(TranslationResponse {
                        segments,
                        provider,
                        cached: true,
                    });
                }
            }
        }
        let key = credential(&app, &provider)?;
        let mut segments = Vec::with_capacity(request.segments.len());
        for chunk in request.segments.chunks(50) {
            let batch = TranslationRequest {
                segments: chunk.to_vec(),
                ..request.clone()
            };
            let translated = match provider.as_str() {
                "google" => google(&batch, &key)?,
                "microsoft" => microsoft(&app, &batch, &key)?,
                "ai" => ai(&app, &batch, &key)?,
                _ => unreachable!(),
            };
            validate_result(&batch.segments, &translated)?;
            segments.extend(translated);
        }
        if let Some(path) = cache_path(&app, &request) {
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
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temporary_credentials_path() -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir()
            .join(format!("skills-space-translation-{suffix}"))
            .join(CREDENTIALS_FILE)
    }

    #[test]
    fn credentials_file_round_trip() {
        let path = temporary_credentials_path();
        let credentials = BTreeMap::from([
            ("google".to_owned(), "google-key".to_owned()),
            ("microsoft".to_owned(), "microsoft-key".to_owned()),
        ]);

        write_credentials_file(&path, &credentials).unwrap();
        assert_eq!(read_credentials_file(&path).unwrap(), credentials);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }

        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn missing_credentials_file_is_empty() {
        let path = temporary_credentials_path();
        assert!(read_credentials_file(&path).unwrap().is_empty());
    }
}
