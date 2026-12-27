use super::*;
use std::io::{ErrorKind, Write};

static LOCK: Mutex<()> = Mutex::new(());
const UNAVAILABLE: &str = "Translation key file unavailable.";
const MISSING: &str = "Translation credential is unavailable.";
type Keys = BTreeMap<String, String>;

fn read(path: &Path) -> Result<Keys, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Keys::new()),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

fn write(path: &Path, keys: &Keys) -> std::io::Result<()> {
    if keys.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            result => result,
        };
    }
    let dir = path.parent().ok_or(ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    tmp.write_all(&serde_json::to_vec_pretty(keys)?)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

fn base(url: &str) -> &str {
    url.trim().trim_end_matches('/')
}

fn saved_key<'a>(keys: &'a Keys, url: &str) -> Option<&'a str> {
    // Legacy files only have the provider name. Use them for the saved URL only.
    if base(url).is_empty()
        || keys
            .get("aiBaseUrl")
            .is_some_and(|bound| base(bound) != base(url))
    {
        return None;
    }
    keys.get("ai").map(|v| v.trim()).filter(|v| !v.is_empty())
}

fn validate_key(value: String) -> Result<String, String> {
    if value.trim().is_empty() || value.len() > 1000 || value.contains(['\r', '\n']) {
        return Err(MISSING.into());
    }
    Ok(value.trim().to_owned())
}

fn resolve_key(
    path: &Path,
    saved_url: &str,
    requested_url: &str,
    key: Option<String>,
) -> Result<String, String> {
    if let Some(value) = key {
        return validate_key(value);
    }
    if base(saved_url) != base(requested_url) {
        return Err(MISSING.into());
    }
    saved_key(&read(path)?, saved_url)
        .map(str::to_owned)
        .ok_or_else(|| MISSING.into())
}

pub(super) fn resolve(
    app: &AppHandle,
    draft: Option<TranslationPreferences>,
    key: Option<String>,
) -> Result<(TranslationPreferences, String), String> {
    let _lock = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let saved = crate::preferences::read(app)?.translation;
    if draft.is_none() && !saved.enabled {
        return Err("Translation disabled.".into());
    }
    let mut config = draft.unwrap_or_else(|| saved.clone());
    normalize(&mut config)?;
    let value = resolve_key(
        &credentials_path(app)?,
        &saved.ai_base_url,
        &config.ai_base_url,
        key,
    )?;
    Ok((config, value))
}

pub(super) fn has(app: &AppHandle) -> Result<bool, String> {
    let _lock = LOCK.lock().map_err(|_| UNAVAILABLE)?;
    let saved = crate::preferences::read(app)?.translation;
    Ok(saved_key(&read(&credentials_path(app)?)?, &saved.ai_base_url).is_some())
}

fn update<T>(
    path: &Path,
    saved_url: &str,
    config: &TranslationPreferences,
    key: Option<String>,
    clear: bool,
    save: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let same = base(saved_url) == base(&config.ai_base_url);
    if !clear && same && key.is_none() && !config.enabled {
        return save();
    }
    let previous = read(path)?;
    let mut next = previous.clone();
    if clear {
        next.remove("ai");
        next.remove("aiBaseUrl");
    } else {
        let value = match key {
            Some(value) => validate_key(value)?,
            None if same => saved_key(&previous, saved_url).ok_or(MISSING)?.to_owned(),
            None => return Err(MISSING.into()),
        };
        next.insert("ai".into(), value);
        next.insert("aiBaseUrl".into(), base(&config.ai_base_url).into());
    }
    if next == previous {
        return save();
    }
    write(path, &next).map_err(|_| UNAVAILABLE)?;
    let result = save();
    if result.is_err() {
        write(path, &previous).map_err(|_| UNAVAILABLE)?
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
    let mut prefs = crate::preferences::read(&app)?;
    let saved = &prefs.translation;
    if clear {
        if !config.ai_base_url.is_empty() {
            config = saved.clone();
        }
        config.enabled = false;
    } else if config.enabled
        || key.is_some()
        || config.ai_base_url != saved.ai_base_url
        || config.ai_model != saved.ai_model
    {
        normalize(&mut config)?;
    }
    let saved_url = saved.ai_base_url.clone();
    prefs.translation = config.clone();
    update(
        &credentials_path(&app)?,
        &saved_url,
        &config,
        key,
        clear,
        || crate::preferences::upstream_save_preferences(app, prefs),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config(url: &str) -> TranslationPreferences {
        TranslationPreferences {
            enabled: true,
            ai_base_url: url.into(),
            ..Default::default()
        }
    }
    #[test]
    fn legacy_key_is_bound_on_save_and_other_providers_survive_clear() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CREDENTIALS_FILE);
        fs::write(
            &path,
            br#"{"ai":"fixture","google":"unused","microsoft":"other"}"#,
        )
        .unwrap();
        let url = "https://example.invalid/v1";
        let other = "https://other.invalid/v1";
        assert_eq!(
            resolve_key(&path, url, &format!("{url}/"), None).unwrap(),
            "fixture"
        );
        assert!(resolve_key(&path, url, other, None).is_err());
        assert!(update(&path, url, &config(other), None, false, || Ok(())).is_err());
        update(&path, url, &config(url), None, false, || Ok(())).unwrap();
        assert!(resolve_key(&path, other, other, None).is_err());
        update(
            &path,
            url,
            &config(other),
            Some("new".into()),
            false,
            || Ok(()),
        )
        .unwrap();
        assert_eq!(resolve_key(&path, other, other, None).unwrap(), "new");
        assert!(resolve_key(&path, url, url, None).is_err());
        update(&path, other, &config(""), None, true, || Ok(())).unwrap();
        let remaining = read(&path).unwrap();
        assert_eq!(remaining.len(), 2);
        assert_eq!(remaining["google"], "unused");
        assert_eq!(remaining["microsoft"], "other");
    }

    #[test]
    fn file_round_trip_rollback_and_removal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local").join(CREDENTIALS_FILE);
        let url = "https://example.invalid";
        assert!(read(&path).unwrap().is_empty());
        update(&path, "", &config(url), Some("first".into()), false, || {
            Ok(())
        })
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        for clear in [false, true] {
            assert!(update(
                &path,
                url,
                &config(url),
                Some("second".into()),
                clear,
                || Err::<(), _>("save failed".into())
            )
            .is_err());
            assert_eq!(resolve_key(&path, url, url, None).unwrap(), "first");
        }
        update(&path, url, &config(url), None, true, || Ok(())).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn invalid_file_is_not_overwritten_or_included_in_errors() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CREDENTIALS_FILE);
        fs::write(&path, "malformed fixture").unwrap();
        assert_eq!(
            update(
                &path,
                "",
                &config("https://example.invalid"),
                Some("new".into()),
                false,
                || Ok(())
            )
            .unwrap_err(),
            UNAVAILABLE
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "malformed fixture");
    }
}
