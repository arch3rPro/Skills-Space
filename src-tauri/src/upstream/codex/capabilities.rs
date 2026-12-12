use super::*;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub write_config: bool,
    pub write_defaults: bool,
    pub name_rules: bool,
    pub list_plugins: bool,
    pub list_marketplaces: bool,
    pub install_plugins: bool,
    pub uninstall_plugins: bool,
}
// Cache only interface inspection, keyed by the executable identity and its metadata.
// Never execute a mutation as a capability probe.
pub(super) fn inspect_capabilities(engine: &Engine, binary: &Path, cwd: &Path) -> Capabilities {
    static CACHE: OnceLock<Mutex<BTreeMap<String, Capabilities>>> = OnceLock::new();
    let fingerprint = executable_key(engine, binary);
    let key = fingerprint.clone();
    let cache = CACHE.get_or_init(|| Mutex::new(BTreeMap::new()));
    if let Some(value) = cache
        .lock()
        .ok()
        .and_then(|values| values.get(&key).cloned())
    {
        return value;
    }
    let persistent = engine
        .app_cache
        .as_ref()
        .filter(|_| !engine.isolated)
        .map(|cache| {
            cache
                .join("codex-capabilities")
                .join(format!("{}.json", document_diff::revision(key.as_bytes())))
        });
    if let Some(path) = &persistent {
        if let Some(value) = fs::symlink_metadata(path)
            .ok()
            .filter(|metadata| metadata.is_file() && metadata.len() <= 16 * 1024)
            .and_then(|_| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<Capabilities>(&bytes).ok())
        {
            if let Ok(mut values) = cache.lock() {
                values.insert(key, value.clone());
            }
            return value;
        }
    }
    let supports = |args: &[&str], flags: &[&str]| -> Option<bool> {
        let output = run_process_with_timeout(
            command(engine, binary, cwd).args(args).arg("--help"),
            Duration::from_secs(5),
        )
        .ok()?;
        output.success.then(|| {
            flags
                .iter()
                .all(|flag| output.stdout.split_whitespace().any(|word| word == *flag))
        })
    };
    let (list, marketplace, add, remove, schema) = thread::scope(|scope| {
        let list = scope.spawn(|| {
            supports(
                &["plugin", "list"],
                &["--json", "--available", "--marketplace"],
            )
        });
        let marketplace = scope.spawn(|| supports(&["plugin", "marketplace", "list"], &["--json"]));
        let add = scope.spawn(|| supports(&["plugin", "add"], &["--json"]));
        let remove = scope.spawn(|| supports(&["plugin", "remove"], &["--json"]));
        let schema = scope.spawn(|| read_schema(engine, binary, cwd));
        (
            list.join().ok().flatten(),
            marketplace.join().ok().flatten(),
            add.join().ok().flatten(),
            remove.join().ok().flatten(),
            schema.join().ok().and_then(Result::ok),
        )
    });
    let plugin_capabilities = Capabilities {
        list_plugins: list.unwrap_or_default(),
        list_marketplaces: marketplace.unwrap_or_default(),
        install_plugins: add.unwrap_or_default(),
        uninstall_plugins: remove.unwrap_or_default(),
        ..Capabilities::default()
    };
    let Some(schema) = schema else {
        return plugin_capabilities;
    };
    let value = Capabilities {
        list_plugins: plugin_capabilities.list_plugins,
        list_marketplaces: plugin_capabilities.list_marketplaces,
        install_plugins: plugin_capabilities.install_plugins,
        uninstall_plugins: plugin_capabilities.uninstall_plugins,
        ..schema
    };
    if [list, marketplace, add, remove].iter().all(Option::is_some) {
        if let (Some(path), Ok(bytes)) = (&persistent, serde_json::to_vec(&value)) {
            if path
                .parent()
                .is_some_and(|parent| fs::create_dir_all(parent).is_ok())
            {
                let _ = pi::write_bytes(path, &bytes);
            }
        }
    }
    if let Ok(mut values) = cache.lock() {
        values.insert(key, value.clone());
    }
    value
}

fn read_schema(engine: &Engine, binary: &Path, cwd: &Path) -> Result<Capabilities, String> {
    let directory = TemporaryDirectory::new()?;
    let output = run_process_with_timeout(
        command(engine, binary, cwd)
            .args(["app-server", "generate-json-schema", "--out"])
            .arg(&directory.0),
        Duration::from_secs(20),
    )?;
    if !output.success {
        return Err(output.stderr);
    }
    let read = |name: &str| -> Value {
        fs::read(directory.0.join("v2").join(format!("{name}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Value::Null)
    };
    let write = read("ConfigValueWriteParams");
    let batch = read("ConfigBatchWriteParams");
    let skills = read("SkillsConfigWriteParams");
    Ok(Capabilities {
        write_config: ["keyPath", "value", "mergeStrategy", "expectedVersion"]
            .iter()
            .all(|key| write["properties"].get(key).is_some()),
        write_defaults: ["edits", "expectedVersion"]
            .iter()
            .all(|key| batch["properties"].get(key).is_some()),
        name_rules: skills["properties"].get("name").is_some(),
        ..Capabilities::default()
    })
}

pub(super) fn executable_key(engine: &Engine, binary: &Path) -> String {
    let metadata = fs::metadata(binary).ok();
    format!(
        "v1:{:?}:{}:{}:{:?}:{:?}",
        engine.home,
        engine.isolated,
        identity(binary).display(),
        metadata.as_ref().map(|m| m.len()),
        metadata.and_then(|m| m.modified().ok())
    )
}

pub(super) fn version(engine: &Engine, binary: &Path, cwd: &Path) -> Result<String, String> {
    static VERSIONS: OnceLock<Mutex<BTreeMap<String, String>>> = OnceLock::new();
    let key = executable_key(engine, binary);
    let cache = VERSIONS.get_or_init(Default::default);
    if let Some(version) = cache.lock().ok().and_then(|cache| cache.get(&key).cloned()) {
        return Ok(version);
    }
    let output = run_process_with_timeout(
        command(engine, binary, cwd).arg("--version"),
        Duration::from_secs(5),
    )?;
    if !output.success {
        return Err("Cannot read Codex CLI version.".into());
    }
    let result = output.stdout.trim().to_owned();
    if let Ok(mut cache) = cache.lock() {
        cache.insert(key, result.clone());
    }
    Ok(result)
}
