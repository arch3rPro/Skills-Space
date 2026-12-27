use super::*;
use keyring::{Entry, Error};

static LOCK: Mutex<()> = Mutex::new(());
const UNAVAILABLE: &str = "Credential store unavailable.";
const MISSING: &str = "Translation credential is unavailable.";
fn entry(app: &AppHandle, account: &str) -> Result<Entry, String> {
    let service = format!("{}.translation", app.config().identifier);
    Entry::new(&service, account).map_err(|_| UNAVAILABLE.into())
}
fn read(e: &Entry) -> Result<Option<String>, String> {
    match e.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(Error::NoEntry) => Ok(None),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}
fn write(e: &Entry, value: Option<&str>) -> Result<(), String> {
    match value {
        Some(v) => e.set_password(v).map_err(|_| UNAVAILABLE)?,
        None => match e.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => (),
            Err(_) => return Err(UNAVAILABLE.into()),
        },
    }
    if read(e)?.as_deref() != value {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}
fn account(url: &str) -> String {
    format!(
        "ai-{:x}",
        Sha256::digest(url.trim().trim_end_matches('/').as_bytes())
    )
}
fn migrate(
    path: &Path,
    url: &str,
    open: impl Fn(&str) -> Result<Entry, String>,
) -> Result<(), String> {
    let values = match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice::<BTreeMap<String, String>>(&bytes).map_err(|_| UNAVAILABLE)?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(UNAVAILABLE.into()),
    };
    for (provider, value) in values {
        let name = if provider == "ai" {
            account(url)
        } else {
            format!("legacy-{provider}")
        };
        let e = open(&name)?;
        match read(&e)? {
            None => write(&e, Some(&value))?,
            Some(saved) if saved == value => (),
            Some(_) => return Err("Credential migration conflict.".into()),
        }
    }
    fs::remove_file(path).map_err(|_| UNAVAILABLE.into())
}
fn current(app: &AppHandle) -> Result<TranslationPreferences, String> {
    let config = crate::preferences::read(app)?.translation;
    migrate(&credentials_path(app)?, &config.ai_base_url, |id| {
        entry(app, id)
    })?;
    Ok(config)
}
pub(super) fn resolve(
    app: &AppHandle,
    draft: Option<TranslationPreferences>,
    key: Option<String>,
) -> Result<(TranslationPreferences, String), String> {
    let _lock = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let saved = current(app)?;
    if draft.is_none() && !saved.enabled {
        return Err("Translation disabled.".into());
    }
    let mut config = draft.unwrap_or_else(|| saved.clone());
    normalize(&mut config)?;
    let value = match key {
        Some(value) => validate_key(value)?,
        None if account(&config.ai_base_url) == account(&saved.ai_base_url) => {
            read(&entry(app, &account(&config.ai_base_url))?)?.ok_or(MISSING)?
        }
        _ => return Err(MISSING.into()),
    };
    Ok((config, value))
}
fn validate_key(value: String) -> Result<String, String> {
    if value.trim().is_empty() || value.len() > 1000 || value.contains(['\r', '\n']) {
        return Err(MISSING.into());
    }
    Ok(value.trim().to_owned())
}
pub(super) fn has(app: &AppHandle) -> Result<bool, String> {
    let _lock = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let saved = current(app)?;
    if saved.ai_base_url.is_empty() {
        return Ok(false);
    }
    Ok(read(&entry(app, &account(&saved.ai_base_url))?)?.is_some_and(|v| !v.trim().is_empty()))
}
fn commit<T>(
    e: &Entry,
    old: Option<&str>,
    next: Option<&str>,
    save: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if old == next {
        return save();
    }
    let result = write(e, next).and_then(|_| save());
    if result.is_err() {
        write(e, old)?
    }
    result
}
pub(super) fn save(
    app: AppHandle,
    mut config: TranslationPreferences,
    key: Option<String>,
    clear: bool,
) -> Result<crate::preferences::Preferences, String> {
    let _lock = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let saved = current(&app)?;
    let mut prefs = crate::preferences::read(&app)?;
    let old_id = account(&saved.ai_base_url);
    if clear {
        config.enabled = false;
        if !config.ai_base_url.is_empty() {
            config = saved.clone();
            config.enabled = false;
        }
    } else if config.enabled
        || key.is_some()
        || config.ai_base_url != saved.ai_base_url
        || config.ai_model != saved.ai_model
    {
        normalize(&mut config)?;
    }
    let id = if clear {
        old_id.clone()
    } else {
        account(&config.ai_base_url)
    };
    prefs.translation = config;
    if !clear && !prefs.translation.enabled && key.is_none() && id == old_id {
        return crate::preferences::upstream_save_preferences(app, prefs);
    }
    let e = entry(&app, &id)?;
    let old = read(&e)?;
    let next = if clear {
        None
    } else {
        Some(match key {
            Some(value) => validate_key(value)?,
            None if id == old_id => old.clone().ok_or(MISSING)?,
            _ => return Err(MISSING.into()),
        })
    };
    // A service change replaces the single active configuration. Roll both entries
    // back if the preference file cannot be written.
    commit(&e, old.as_deref(), next.as_deref(), || {
        if id != old_id && !saved.ai_base_url.is_empty() {
            let previous = entry(&app, &old_id)?;
            let previous_key = read(&previous)?;
            return commit(&previous, previous_key.as_deref(), None, || {
                crate::preferences::upstream_save_preferences(app, prefs)
            });
        }
        crate::preferences::upstream_save_preferences(app, prefs)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring::mock::MockCredential;
    #[test]
    fn rollback_and_migration_keep_the_previous_key() {
        let e = Entry::new_with_credential(Box::new(MockCredential::default()));
        write(&e, Some("fixture")).unwrap();
        assert!(commit(&e, Some("fixture"), Some("new"), || Err::<(), _>(
            "disk".into()
        ))
        .is_err());
        assert_eq!(read(&e).unwrap().as_deref(), Some("fixture"));
        let path =
            std::env::temp_dir().join(format!("translation-migration-{}.json", std::process::id()));
        fs::write(&path, br#"{"ai":"fixture"}"#).unwrap();
        assert!(migrate(&path, "https://example.org", |_| Err("locked".into())).is_err());
        assert!(path.exists());
        migrate(&path, "https://example.org", |id| {
            assert_eq!(id, account("https://example.org/"));
            Ok(Entry::new_with_credential(Box::new(
                MockCredential::default(),
            )))
        })
        .unwrap();
        assert!(!path.exists());
        assert_ne!(
            account("https://example.org"),
            account("https://other.invalid")
        );
    }
}

#[cfg(test)]
#[test]
#[ignore = "Uses an isolated, disposable system credential entry"]
fn disposable_translation_keyring_round_trip() {
    let id = format!(
        "settings-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let open = || Entry::new("skills-space-isolated-test", &id).unwrap();
    let first = open();
    assert!(read(&first).unwrap().is_none());
    write(&first, Some("fixture")).unwrap();
    let from_new_handle = read(&open());
    write(&first, None).unwrap();
    assert_eq!(from_new_handle.unwrap().as_deref(), Some("fixture"));
    assert!(read(&open()).unwrap().is_none());
}
