//! Read-only lock/source planning and verification around the original experimental_install.
use super::*;
use std::collections::{BTreeSet, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestorePath {
    pub(super) path: String,
    pub(super) kind: String,
    pub(super) hash: Option<String>,
    pub(super) link_target: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreItem {
    commit: Option<String>,
    skill: String,
    source: String,
    source_type: String,
    path: String,
    source_hash: Option<String>,
    recorded_hash: Option<String>,
    action: String,
    additional: bool,
    affected_agents: Vec<String>,
    before: RestorePath,
    issue: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestorePlan {
    target: Target,
    lock_path: String,
    lock_hash: String,
    agents: Vec<String>,
    items: Vec<RestoreItem>,
    observed: Vec<RestorePath>,
    warnings: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    skill: String,
    path: String,
    status: String,
    changed: bool,
    after_kind: String,
    content_matches: bool,
    content_state: &'static str,
    lock_matches: bool,
    lock_state: &'static str,
    lock_changed: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    plan: RestorePlan,
    items: Vec<RestoreOutcome>,
    inventory: Option<Inventory>,
    warnings: Vec<String>,
    logs: String,
}
#[derive(Clone)]
pub(super) struct Prepared {
    plan: RestorePlan,
    expected: BTreeMap<String, SourceSnapshot>,
}
pub(super) fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name.is_ascii()
        && !name.starts_with('-')
        && name != "*"
        && !name.chars().any(char::is_control)
}
pub(super) fn folder_name(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_ascii_lowercase().chars() {
        if c.is_ascii_alphanumeric() || "._".contains(c) {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches(['.', '-']).chars().take(255).collect()
}
pub(super) fn file_hash(engine: &Engine, path: &Path) -> Result<String, String> {
    let output = run_process(
        engine
            .command(&engine.node, &engine.home)
            .arg(engine.resources.join("inspect-skill-documents.mjs"))
            .arg("--hash-file")
            .arg(path),
    )?;
    let value = output.stdout.trim();
    if !output.success || value.len() != 64 || !value.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Could not fingerprint the project lock file.".into());
    }
    Ok(value.into())
}
fn read_lock(project: &Path) -> Result<(Vec<u8>, serde_json::Value), String> {
    read_lock_with_empty(project, false)
}
fn read_lock_with_empty(
    project: &Path,
    allow_empty: bool,
) -> Result<(Vec<u8>, serde_json::Value), String> {
    let path = project.join("skills-lock.json");
    let meta =
        fs::symlink_metadata(&path).map_err(|e| format!("Cannot read skills-lock.json: {e}"))?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return Err(
            "Choose a regular skills-lock.json within 1 MiB; symbolic links are not restored."
                .into(),
        );
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() > 1024 * 1024 {
        return Err("Lock file exceeds limits.".into());
    }
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid skills-lock.json: {e}"))?;
    let skills = value["skills"]
        .as_object()
        .ok_or("skills-lock.json must contain a skills object.")?;
    if !matches!(value["version"].as_u64(), Some(1 | 2))
        || !allow_empty && skills.is_empty()
        || skills.len() > 200
    {
        return Err("Restore requires a version 1 or 2 lock containing 1–200 skills.".into());
    }
    Ok((bytes, value))
}
pub(super) fn link_destination(path: &Path) -> Option<PathBuf> {
    let target = fs::read_link(path).ok()?;
    let absolute = if target.is_absolute() {
        target
    } else {
        dunce::canonicalize(path.parent()?).ok()?.join(target)
    };
    let mut normalized = PathBuf::new();
    for part in absolute.components() {
        match part {
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            std::path::Component::CurDir => {}
            part => normalized.push(part.as_os_str()),
        }
    }
    // Windows read_link may return a verbatim absolute target; records use CLI paths.
    Some(dunce::simplified(&normalized).to_path_buf())
}
pub(super) fn observe(engine: &Engine, path: &Path) -> RestorePath {
    let mut out = RestorePath {
        path: path.to_string_lossy().into_owned(),
        kind: "unknown".into(),
        hash: None,
        link_target: None,
    };
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => out.kind = "missing".into(),
        Ok(m) => {
            out.kind = if m.is_symlink() {
                "link"
            } else if m.is_dir() {
                "directory"
            } else {
                "other"
            }
            .into();
            if m.is_symlink() {
                out.link_target = fs::read_link(path)
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned());
            }
            if path.is_dir() {
                out.hash = engine
                    .documents(std::slice::from_ref(&out.path))
                    .ok()
                    .and_then(|d| d.get(&out.path).and_then(|doc| doc.legacy_hash.clone()));
            }
        }
        _ => {}
    }
    out
}
// Batch hashes by resolved directory so shared Agent paths are read once per check.
pub(super) fn observations(
    engine: &Engine,
    paths: impl IntoIterator<Item = PathBuf>,
) -> BTreeMap<String, RestorePath> {
    let mut result = BTreeMap::new();
    let mut directories = BTreeSet::new();
    let mut resolved = BTreeMap::new();
    for path in paths {
        let key = path.to_string_lossy().into_owned();
        if result.contains_key(&key) {
            continue;
        }
        let mut item = RestorePath {
            path: key.clone(),
            kind: "unknown".into(),
            hash: None,
            link_target: None,
        };
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => item.kind = "missing".into(),
            Ok(meta) => {
                item.kind = if meta.is_symlink() {
                    "link"
                } else if meta.is_dir() {
                    "directory"
                } else {
                    "other"
                }
                .into();
                if meta.is_symlink() {
                    item.link_target = fs::read_link(&path)
                        .ok()
                        .map(|p| p.to_string_lossy().into_owned());
                }
                if path.is_dir() {
                    if let Ok(real) = fs::canonicalize(&path) {
                        let real = real.to_string_lossy().into_owned();
                        directories.insert(real.clone());
                        resolved.insert(key.clone(), real);
                    }
                }
            }
            _ => {}
        }
        result.insert(key, item);
    }
    let mut hashes = BTreeMap::new();
    let directories = directories.into_iter().collect::<Vec<_>>();
    for batch in directories.chunks(100) {
        if let Ok(docs) = engine.documents(batch) {
            for (path, doc) in docs {
                hashes.insert(path, doc.legacy_hash);
            }
        }
    }
    for (path, real) in resolved {
        if let Some(item) = result.get_mut(&path) {
            item.hash = hashes.get(&real).cloned().flatten();
        }
    }
    result
}

#[derive(Serialize)]
pub struct RestoreRecord {
    skill: String,
    source: String,
}
#[tauri::command]
pub async fn upstream_restore_records(
    app: AppHandle,
    target: Target,
) -> Result<Vec<RestoreRecord>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = Engine::from_app(&app)?;
        if target.scope != "project" {
            return Err("Select a project.".into());
        }
        let project = target.directory(&engine.home)?;
        if fs::symlink_metadata(project.join("skills-lock.json"))
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Ok(vec![]);
        }
        let (_, lock) = read_lock_with_empty(&project, true)?;
        Ok(lock["skills"]
            .as_object()
            .ok_or("Missing project skills.")?
            .iter()
            .map(|(name, entry)| RestoreRecord {
                skill: name.clone(),
                source: display_source(entry["source"].as_str().unwrap_or("unknown")),
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn node_skills(
    engine: &Engine,
    mixed: bool,
    project: &Path,
) -> Result<Vec<(String, String, PathBuf, String)>, String> {
    let output = run_process(
        engine
            .command(&engine.node, project)
            .arg(engine.resources.join("inspect-upstream-dependencies.mjs"))
            .arg(project)
            .arg(serde_json::json!({"mixedRestore":mixed,"remote":false}).to_string()),
    )?;
    if !output.success {
        return Err(format!("Dependency discovery failed: {}", output.stderr));
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Found {
        name: String,
        package_name: String,
        path: String,
    }
    #[derive(Deserialize)]
    struct Discovery {
        skills: Vec<Found>,
    }
    let discovery: Discovery = serde_json::from_str(&output.stdout).map_err(|e| e.to_string())?;
    let docs = engine.documents(
        &discovery
            .skills
            .iter()
            .map(|s| s.path.clone())
            .collect::<Vec<_>>(),
    )?;
    let mut out = Vec::new();
    for skill in discovery.skills {
        let doc = docs
            .get(&skill.path)
            .ok_or("Missing dependency content observation.")?;
        if doc.name.as_deref() != Some(&skill.name) || doc.internal {
            return Err("Dependency identity could not be verified.".into());
        }
        out.push((
            skill.name,
            skill.package_name,
            PathBuf::from(skill.path),
            doc.hash
                .clone()
                .ok_or("Dependency source exceeds verification limits.")?,
        ));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    Ok(out)
}
fn display_source(value: &str) -> String {
    if reqwest::Url::parse(value)
        .is_ok_and(|u| u.password().is_some() || (!u.username().is_empty() && u.scheme() != "ssh"))
    {
        "[credential-bearing source]".into()
    } else {
        value.into()
    }
}
pub(super) fn local_snapshot(
    engine: &Engine,
    target: &Target,
    name: &str,
    entry: &serde_json::Value,
) -> Result<SourceSnapshot, String> {
    let source = entry["sourceUrl"]
        .as_str()
        .or_else(|| entry["source"].as_str())
        .ok_or("Unknown local source.")?;
    if entry["ref"].as_str().is_some() {
        return Err("A local source with a Git ref cannot be reliably restored.".into());
    }
    let project = target.directory(&engine.home)?;
    let root = if Path::new(source).is_absolute() {
        PathBuf::from(source)
    } else {
        project.join(source)
    };
    let folder = entry["skillPath"]
        .as_str()
        .map(|s| {
            s.strip_suffix("/SKILL.md")
                .or_else(|| s.strip_suffix("SKILL.md"))
                .unwrap_or(s)
                .trim_end_matches('/')
        })
        .unwrap_or("");
    let path = if folder.is_empty() || source.ends_with(".git") {
        fs::canonicalize(&root).map_err(|e| e.to_string())?
    } else {
        contained_path(&fs::canonicalize(&root).map_err(|e| e.to_string())?, folder)?
    };
    let original = entry["skillName"].as_str().unwrap_or(name);
    let preview = inspect(engine, &path.to_string_lossy())?;
    let skill = preview
        .skills
        .into_iter()
        .find(|s| s.name == original)
        .ok_or("Recorded local skill is missing, hidden or renamed.")?;
    if original != name {
        let (signature, hash) = renamed_document(
            engine,
            &path.join(&skill.path),
            name,
            skill.signature.as_deref(),
        )?;
        return Ok(SourceSnapshot {
            commit: None,
            internal: false,
            signature: Some(signature),
            hashes: vec![hash],
        });
    }
    let mut hashes = vec![skill
        .fingerprint
        .ok_or("Local source exceeds verification limits.")?];
    // Global installs made by older CLI versions used the legacy folder hash.
    if entry[revision_key(target, entry)].as_str() != Some(&hashes[0]) {
        let directory = path.join(&skill.path).to_string_lossy().into_owned();
        let docs = engine.documents(std::slice::from_ref(&directory))?;
        if let Some(legacy) = docs.get(&directory).and_then(|doc| doc.legacy_hash.clone()) {
            hashes.push(legacy);
        }
    }
    Ok(SourceSnapshot {
        commit: None,
        internal: false,
        signature: Some(
            skill
                .signature
                .ok_or("Local source exceeds verification limits.")?,
        ),
        hashes,
    })
}
fn entry_snapshot(
    engine: &Engine,
    target: &Target,
    name: &str,
    entry: &serde_json::Value,
    cache: &mut SourceCache,
) -> Result<SourceSnapshot, String> {
    let source = entry["sourceUrl"]
        .as_str()
        .or_else(|| entry["source"].as_str())
        .ok_or("Source is unknown.")?;
    if entry["sourceType"] == "well-known" {
        let mut snapshot = provider::snapshot(engine, target, name)?;
        // Restoration compares the project content hash, updates compare the index digest.
        snapshot.hashes.reverse();
        return Ok(snapshot);
    }
    if entry["sourceType"] == "download" {
        let url = entry["sourceUrl"].as_str().ok_or("Missing download URL.")?;
        let alias = entry["skillName"].as_str().map(|original| (original, name));
        let preview = downloads::inspect_with_alias(engine, url, url, false, alias)?;
        let skill = preview
            .skills
            .into_iter()
            .find(|skill| skill.name == name)
            .ok_or("Recorded download skill is missing or renamed.")?;
        return Ok(SourceSnapshot {
            commit: None,
            internal: skill.internal,
            signature: skill.signature,
            hashes: vec![skill
                .fingerprint
                .ok_or("Download exceeds verification limits.")?],
        });
    }
    if matches!(entry["sourceType"].as_str(), Some("git" | "gitlab"))
        && entry["sourceUrl"].as_str().is_none()
        && !source.contains(':')
        && !source.starts_with('.')
        && !source.starts_with('/')
    {
        return Err(
            "Generic Git/GitLab lock entry is missing sourceUrl; upstream cannot restore it."
                .into(),
        );
    }
    source_snapshot_from_entry(
        engine,
        target,
        name,
        installed_source(entry)?.as_ref(),
        cache,
    )
}
#[cfg(test)]
fn prepare(engine: &Engine, target: &Target) -> Result<Prepared, String> {
    prepare_cached(engine, target, &mut SourceCache::default())
}
fn prepare_cached(
    engine: &Engine,
    target: &Target,
    cache: &mut SourceCache,
) -> Result<Prepared, String> {
    if target.scope != "project" {
        return Err("Select a project to restore its skills-lock.json.".into());
    }
    let project = target.directory(&engine.home)?;
    for parent in [project.join(".agents"), project.join(".agents/skills")] {
        match fs::symlink_metadata(parent) {
            Ok(m) if m.is_symlink() || !m.is_dir() => return Err(
                "The project shared skills root must be a real directory. Inspect its links first."
                    .into(),
            ),
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    let (bytes, lock) = read_lock(&project)?;
    let lock_path = project.join("skills-lock.json");
    let lock_hash = file_hash(engine, &lock_path)?;
    if fs::read(&lock_path).map_err(|e| e.to_string())? != bytes {
        return Err("Lock file changed during preview. Inspect again.".into());
    }
    let definitions: Vec<AgentDefinition> = serde_json::from_slice(
        &fs::read(engine.resources.join("agents.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let agents: Vec<_> = definitions
        .iter()
        .filter(|a| a.project_path == ".agents/skills" && a.universal_visible)
        .map(|a| a.id.clone())
        .collect();
    if agents.is_empty() {
        return Err("Upstream universal Agent metadata is unavailable.".into());
    }
    let inventory = engine.inventory(target)?;
    let entries = lock["skills"].as_object().unwrap();
    let mut paths: BTreeSet<PathBuf> = inventory
        .skills
        .iter()
        .map(|s| PathBuf::from(&s.path))
        .collect();
    for name in entries.keys() {
        paths.insert(project.join(".agents/skills").join(folder_name(name)));
        for agent in &inventory.agents {
            for base in std::iter::once(&agent.path).chain(agent.additional_paths.iter()) {
                paths.insert(Path::new(base).join(folder_name(name)));
            }
        }
    }
    let observed_cache = observations(engine, paths);
    let mut locations = Vec::new();
    for entry in entries.values().filter(|e| {
        matches!(e["sourceType"].as_str(), Some("github" | "gitlab" | "git"))
            && !e["subagents"].is_array()
            && !e["pluginName"].is_string()
    }) {
        if let Some(source) = update_scope::git_address(entry) {
            let location = cache
                .locations
                .entry(source.clone())
                .or_insert_with(|| parsed_git_location(&parsed_source(engine, &source)?));
            if let Ok(location) = location {
                let mut location = location.clone();
                location.reference = installed_source(entry)?["ref"]
                    .as_str()
                    .map(str::to_owned)
                    .or(location.reference);
                locations.push(location);
            }
        }
    }
    cache.warm(engine, locations)?;
    let mut expected = BTreeMap::new();
    let mut items = Vec::new();
    let mut destinations = HashSet::new();
    let mut add_item = |name: &str,
                        entry: &serde_json::Value,
                        snapshot: Result<SourceSnapshot, String>,
                        additional: bool,
                        action: &str|
     -> Result<(), String> {
        if !safe_name(name) {
            return Err(
                "A lock/dependency skill name cannot be safely restored by this GUI.".into(),
            );
        }
        let folder = folder_name(name);
        if folder.is_empty() || !destinations.insert(folder.clone()) {
            return Err("Duplicate or colliding skill destinations prevent a reliable restore. Inspect the lock and dependencies.".into());
        }
        let path = project.join(".agents/skills").join(folder);
        let before = observed_cache
            .get(path.to_string_lossy().as_ref())
            .cloned()
            .unwrap_or_else(|| observe(engine, &path));
        let mut issue = None;
        let mut source_hash = None;
        match snapshot {
            Ok(snapshot) if snapshot.internal => {
                issue = Some("Internal skills are not available in this restore workflow.".into());
            }
            Ok(snapshot) => {
                source_hash = snapshot.hashes.first().cloned();
                expected.insert(name.into(), snapshot);
            }
            Err(e) => issue = Some(e),
        }
        if before.kind != "missing" && before.hash.is_none() {
            issue=Some("Existing target cannot be fully inspected. Review its actual directory before restoring.".into());
        }
        let resolved = dunce::canonicalize(&path).ok();
        let mut affected: BTreeSet<String> = agents.iter().cloned().collect();
        for record in &inventory.skills {
            if resolved
                .as_ref()
                .is_some_and(|p| Path::new(&record.path) == p)
            {
                affected.extend(record.agents.clone());
            }
        }
        for agent in &inventory.agents {
            for base in std::iter::once(&agent.path).chain(agent.additional_paths.iter()) {
                if link_destination(&Path::new(base).join(folder_name(name))).as_ref()
                    == Some(&path)
                {
                    affected.insert(agent.id.clone());
                }
            }
        }
        items.push(RestoreItem {
            commit: expected
                .get(name)
                .and_then(|snapshot| snapshot.commit.clone()),
            skill: name.into(),
            source: display_source(entry["source"].as_str().unwrap_or("unknown")),
            source_type: entry["sourceType"].as_str().unwrap_or("unknown").into(),
            path: before.path.clone(),
            source_hash,
            recorded_hash: entry["computedHash"].as_str().map(str::to_owned),
            action: action.into(),
            additional,
            affected_agents: affected.into_iter().collect(),
            before,
            issue,
        });
        Ok(())
    };
    for (name, entry) in entries
        .iter()
        .filter(|(_, e)| e["sourceType"] != "node_modules")
    {
        let snapshot = if entry["subagents"].is_array() || entry["pluginName"].is_string() {
            Err("Subagent/plugin lock entries require a separate supported workflow.".into())
        } else {
            entry_snapshot(engine, target, name, entry, cache)
        };
        add_item(name, entry, snapshot, false, "restore")?;
    }
    if entries.values().any(|e| e["sourceType"] == "node_modules") {
        let discovered = node_skills(
            engine,
            entries.values().any(|e| e["sourceType"] != "node_modules"),
            &project,
        )?;
        let found: HashSet<_> = discovered.iter().map(|s| s.0.as_str()).collect();
        for (name, entry) in entries
            .iter()
            .filter(|(n, e)| e["sourceType"] == "node_modules" && !found.contains(n.as_str()))
        {
            add_item(name,entry,Err("Locked dependency skill is absent from node_modules. Install project dependencies and inspect again.".into()),false,"skip")?;
        }
        for (name, package, path, hash) in discovered {
            if entries
                .get(&name)
                .is_some_and(|e| e["sourceType"] != "node_modules")
            {
                return Err("A dependency skill collides with a remote lock skill; upstream could overwrite it. Resolve the duplicate before restoring.".into());
            }
            let old = entries.get(&name);
            let entry = serde_json::json!({"source":package,"sourceType":"node_modules","computedHash":old.and_then(|e|e["computedHash"].as_str())});
            let action = "restore";
            let snapshot = source_install_signature(&path)
                .map(|signature| SourceSnapshot {
                    commit: None,
                    internal: false,
                    signature: Some(signature),
                    hashes: vec![hash],
                })
                .ok_or("Dependency source cannot be fully verified.".into());
            add_item(&name, &entry, snapshot, old.is_none(), action)?;
        }
    }
    items.sort_by(|a, b| a.skill.cmp(&b.skill));
    let mut observed_paths: BTreeSet<PathBuf> = inventory
        .skills
        .iter()
        .map(|s| PathBuf::from(&s.path))
        .collect();
    for agent in &inventory.agents {
        for base in std::iter::once(&agent.path).chain(agent.additional_paths.iter()) {
            for item in &items {
                let path = Path::new(base).join(folder_name(&item.skill));
                if fs::symlink_metadata(&path).is_ok() {
                    observed_paths.insert(path);
                }
            }
        }
    }
    let observed: Vec<_> = observed_paths
        .into_iter()
        .map(|p| {
            observed_cache
                .get(p.to_string_lossy().as_ref())
                .cloned()
                .unwrap_or_else(|| observe(engine, &p))
        })
        .collect();
    if fs::read(&lock_path).map_err(|e| e.to_string())? != bytes {
        return Err("Lock changed while inspecting sources. Inspect again.".into());
    }
    let warnings = observed
        .iter()
        .filter(|p| {
            p.hash.is_none()
                && p.kind != "missing"
                && !items.iter().any(|item| {
                    item.path == p.path
                        || link_destination(Path::new(&p.path)).as_ref()
                            == Some(&PathBuf::from(&item.path))
                })
        })
        .map(|p| format!("Existing installation cannot be fully verified: {}", p.path))
        .collect();
    Ok(Prepared {
        plan: RestorePlan {
            target: Target {
                project_path: Some(project.to_string_lossy().into_owned()),
                ..target.clone()
            },
            lock_path: lock_path.to_string_lossy().into_owned(),
            lock_hash,
            agents,
            items,
            observed,
            warnings,
        },
        expected,
    })
}
fn reviewed(
    engine: &Engine,
    confirmed: &RestorePlan,
    cache: &mut SourceCache,
) -> Result<Prepared, String> {
    let Some(prepared) = cache
        .restoration
        .as_ref()
        .filter(|p| p.plan == *confirmed)
        .cloned()
    else {
        return prepare_cached(engine, &confirmed.target, cache);
    };
    let project = confirmed.target.directory(&engine.home)?;
    for path in [project.join(".agents"), project.join(".agents/skills")] {
        if fs::symlink_metadata(path).is_ok_and(|m| m.is_symlink() || !m.is_dir()) {
            return Err("Project installation directory changed. Check again.".into());
        }
    }
    let (_, lock) = read_lock(&project)?;
    if file_hash(engine, &project.join("skills-lock.json"))? != confirmed.lock_hash {
        return Err("Project installation records changed. Check again.".into());
    }
    let current = observations(
        engine,
        confirmed.observed.iter().map(|p| PathBuf::from(&p.path)),
    );
    if confirmed
        .observed
        .iter()
        .any(|p| current.get(&p.path) != Some(p))
    {
        return Err("Installed files changed. Check again before reinstalling.".into());
    }
    let dependencies = if confirmed
        .items
        .iter()
        .any(|i| i.source_type == "node_modules")
    {
        node_skills(
            engine,
            confirmed
                .items
                .iter()
                .any(|i| i.source_type != "node_modules"),
            &project,
        )?
    } else {
        vec![]
    };
    let expected_names: BTreeSet<_> = confirmed
        .items
        .iter()
        .filter(|i| i.source_type == "node_modules")
        .map(|i| i.skill.as_str())
        .collect();
    if dependencies
        .iter()
        .map(|i| i.0.as_str())
        .collect::<BTreeSet<_>>()
        != expected_names
    {
        return Err("Project dependencies changed. Check again.".into());
    }
    for item in &confirmed.items {
        let snapshot = if item.source_type == "node_modules" {
            let (_, _, path, hash) = dependencies
                .iter()
                .find(|i| i.0 == item.skill)
                .ok_or("Dependency skill is missing.")?;
            SourceSnapshot {
                commit: None,
                internal: false,
                signature: source_install_signature(path),
                hashes: vec![hash.clone()],
            }
        } else {
            entry_snapshot(
                engine,
                &confirmed.target,
                &item.skill,
                &lock["skills"][&item.skill],
                cache,
            )?
        };
        if prepared.expected.get(&item.skill) != Some(&snapshot) {
            return Err("Skill source changed. Check again before reinstalling.".into());
        }
    }
    Ok(prepared)
}

// 1.10.1's install command appends #SHA to file URLs as literal path text.
// Restore these records via the original package's ref option without rewriting
// the lock. The ordinary whole-lock command then skips verified tracked content.
fn restore_file_commits(
    engine: &Engine,
    plan: &RestorePlan,
    lock: &serde_json::Value,
) -> Result<(), String> {
    let project = plan.target.directory(&engine.home)?;
    for item in &plan.items {
        let entry = &lock["skills"][&item.skill];
        let Some(commit) = entry["commit"].as_str() else {
            continue;
        };
        let Some(url) = entry["sourceUrl"]
            .as_str()
            .or_else(|| entry["source"].as_str())
        else {
            continue;
        };
        if item.source_type != "git" || !url.starts_with("file://") {
            continue;
        }
        let expected = item
            .source_hash
            .as_deref()
            .ok_or("Missing locked file source hash.")?;
        if entry["computedHash"] != expected || !is_commit(commit) {
            return Err("Locked Git content differs from the recorded commit.".into());
        }
        if engine
            .documents(std::slice::from_ref(&item.path))?
            .get(&item.path)
            .and_then(|d| d.hash.as_deref())
            == Some(expected)
        {
            continue;
        }
        let original = entry["skillName"].as_str().unwrap_or(&item.skill);
        let mut request = serde_json::json!({
            "restore": true, "scope": "project", "source": url, "commit": commit,
            "skills": [original], "skillPath": entry["skillPath"]
        });
        if original != item.skill {
            request["rename"] = serde_json::json!({(original): item.skill});
        }
        let result = run_git_transfer(
            engine
                .command(&engine.node, &project)
                .arg(engine.resources.join("install-reviewed-git.mjs"))
                .arg(request.to_string()),
            engine.progress.clone(),
        )?;
        if !result.success {
            return Err(format!(
                "Could not restore {} at its installed commit: {}",
                item.skill, result.stderr
            ));
        }
    }
    Ok(())
}

fn restore(engine: &Engine, confirmed: &RestorePlan) -> Result<RestoreResult, String> {
    let _guard = MUTATION
        .try_lock()
        .map_err(|_| "Another skill operation is running.")?;
    let prepared = project_sources::with(engine, &confirmed.target, "restore", true, |cache| {
        reviewed(engine, confirmed, cache)
    })?;
    if prepared.plan != *confirmed {
        return Err(
            "Lock, sources or installed targets changed. Inspect and confirm a fresh restore plan."
                .into(),
        );
    }
    if confirmed.items.iter().any(|i| i.issue.is_some()) {
        return Err("Resolve all restore preview issues before execution.".into());
    }
    let before_lock = engine.lock(&confirmed.target)?;
    let dependencies = confirmed
        .items
        .iter()
        .any(|item| item.source_type == "node_modules");
    let only_dependencies = dependencies
        && confirmed
            .items
            .iter()
            .all(|item| item.source_type == "node_modules");
    let output = restore_file_commits(engine, confirmed, &before_lock).and_then(|()| {
        let base = ["--agent","universal","--no-frozen-lockfile","--copy"];
        if only_dependencies {
            let args = ["sync","--yes","--no-cleanup","--no-remote","--no-gitignore"].into_iter().chain(base).map(String::from).collect::<Vec<_>>();
            engine.cli(&args,&confirmed.target)
        } else if dependencies {
            // install no longer forwards sync flags. The preflight above excludes remote
            // requests and cleanup. Suppress implicit .gitignore writes in nested sync.
            let project = confirmed.target.directory(&engine.home)?;
            let module = reqwest::Url::from_file_path(engine.resources.join("skills/dist/_chunks/install.mjs"))
                .map_err(|_| "Invalid upstream install location.")?;
            run_process(engine.command(&engine.node,&project).args(["--input-type=module","-e",
                "const {runInstallFromLock}=await import(process.argv[1]); await runInstallFromLock(process.argv.slice(2),{gitignore:false});",
                module.as_str()]).args(base))
        } else {
            let args = ["experimental_install"].into_iter().chain(base).map(String::from).collect::<Vec<_>>();
            engine.cli(&args,&confirmed.target)
        }
    });
    let (success, logs) = match output {
        Ok(o) => (o.success, format!("{}\n{}", o.stdout, o.stderr)),
        Err(e) => (false, e),
    };
    let inventory = engine.inventory(&confirmed.target).ok();
    let after_lock = engine.lock(&confirmed.target).ok();
    let mut warnings = Vec::new();
    if !success {
        warnings.push("Execution failed or timed out. Actual state is reported below; no rollback was attempted.".into());
    }
    if inventory.is_none() {
        warnings
            .push("Inventory refresh failed. Inspect actual directories before retrying.".into());
    }
    let target_paths: BTreeSet<PathBuf> = confirmed
        .items
        .iter()
        .map(|i| PathBuf::from(&i.path))
        .collect();
    let mut affected_paths = target_paths.clone();
    for path in &confirmed.observed {
        if target_paths.contains(Path::new(&path.path)) {
            continue;
        }
        let after = observe(engine, Path::new(&path.path));
        let shared_link = path.kind == "link"
            && after.kind == "link"
            && path.link_target == after.link_target
            && dunce::canonicalize(&path.path)
                .ok()
                .is_some_and(|p| target_paths.contains(p.as_path()));
        if shared_link {
            affected_paths.insert(PathBuf::from(&path.path));
        } else if path.hash.is_none() || after != *path {
            warnings.push(format!(
                "Other installation changed or could not be confirmed: {}",
                path.path
            ));
        }
    }
    if let Some(after) = &inventory {
        for skill in &after.skills {
            if !confirmed
                .observed
                .iter()
                .any(|p| Path::new(&p.path) == Path::new(&skill.path))
                && !affected_paths.contains(Path::new(&skill.path))
            {
                warnings.push(format!(
                    "Additional installation observed outside the plan: {}",
                    skill.path
                ));
            }
        }
    }
    if let Some(after) = &after_lock {
        let planned: BTreeSet<_> = confirmed.items.iter().map(|i| i.skill.as_str()).collect();
        let old = before_lock["skills"]
            .as_object()
            .ok_or("Cannot inspect previous lock records.")?;
        let new = after["skills"].as_object();
        if new.is_none()
            || old.keys().any(|n| {
                !planned.contains(n.as_str())
                    && !preserved_lock_entry(engine, &confirmed.target, &before_lock, after, n)
            })
            || new.is_some_and(|m| {
                m.keys()
                    .any(|n| !planned.contains(n.as_str()) && !old.contains_key(n))
            })
        {
            warnings.push("Unplanned lock records changed or could not be inspected.".into());
        }
    } else {
        warnings.push("Lock records could not be read after execution.".into());
    }
    let integrity_ok = warnings
        .iter()
        .all(|w| w.starts_with("Execution failed or timed out."));
    let items = confirmed
        .items
        .iter()
        .map(|item| {
            let after = observe(engine, Path::new(&item.path));
            let expected = prepared.expected.get(&item.skill);
            let signature = tree_signature(Path::new(&item.path));
            let reference = expected.and_then(|e| e.signature.as_ref());
            let content_matches = reference.is_some() && signature.as_ref() == reference;
            let content_state = if content_matches {
                "matching"
            } else if after.kind == "missing" {
                "missing"
            } else if reference.is_none() {
                "unverified"
            } else if signature.is_none() {
                "unreadable"
            } else {
                "different"
            };
            let entry = after_lock.as_ref().map(|l| &l["skills"][&item.skill]);
            let lock_matches = entry.is_some_and(|e| {
                let old = &before_lock["skills"][&item.skill];
                e["sourceType"] == item.source_type
                    && (old["commit"].is_null() || e["commit"] == old["commit"])
                    && e["skillName"] == old["skillName"]
                    && e["ref"] == old["ref"]
                    && e["computedHash"].as_str() == item.source_hash.as_deref()
                    && (item.source_type != "node_modules" || e["source"] == item.source)
            });
            let status = if content_matches && lock_matches && integrity_ok {
                "complete"
            } else if after.kind == "missing"
                || !success
                || after.hash.is_some() && !content_matches
            {
                "failed"
            } else {
                "uncertain"
            };
            RestoreOutcome {
                skill: item.skill.clone(),
                path: item.path.clone(),
                status: status.into(),
                changed: after != item.before,
                after_kind: after.kind,
                content_matches,
                content_state,
                lock_matches,
                lock_state: if lock_matches {
                    "matching"
                } else if entry.is_none() {
                    "unreadable"
                } else if entry.is_some_and(serde_json::Value::is_null) {
                    "missing"
                } else {
                    "different"
                },
                lock_changed: entry != Some(&before_lock["skills"][&item.skill]),
            }
        })
        .collect();
    Ok(RestoreResult {
        plan: confirmed.clone(),
        items,
        inventory,
        warnings,
        logs,
    })
}
#[tauri::command]
pub async fn upstream_restore_plan(
    app: AppHandle,
    webview: tauri::Webview,
    target: Target,
    on_progress: Option<JavaScriptChannelId>,
) -> Result<RestorePlan, String> {
    let progress = on_progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let mut engine = Engine::from_app(&app)?;
        engine.progress = progress;
        engine.report_installation("checking", 0, 0);
        project_sources::with(&engine, &target, "restore", true, |cache| {
            let prepared = prepare_cached(&engine, &target, cache)?;
            let plan = prepared.plan.clone();
            cache.restoration = Some(prepared);
            Ok(plan)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn upstream_restore(app: AppHandle, plan: RestorePlan) -> Result<RestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || restore(&Engine::from_app(&app)?, &plan))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upstream::tests::engine;
    fn target(project: &Path) -> Target {
        Target {
            host: "local".into(),
            scope: "project".into(),
            project_path: Some(project.to_string_lossy().into_owned()),
        }
    }
    fn source(path: &Path, name: &str, version: &str) {
        crate::upstream::tests::declare_dependency(path);
        fs::create_dir_all(path).unwrap();
        fs::write(
            path.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: Restore fixture\n---\n# {version}\n"),
        )
        .unwrap();
    }
    fn git(engine: &Engine, path: &Path, args: &[&str]) {
        let output = run_process(engine.command(Path::new("git"), path).args(args)).unwrap();
        assert!(output.success, "{}", output.stderr);
    }
    fn commit(engine: &Engine, path: &Path) {
        git(engine, path, &["add", "."]);
        git(
            engine,
            path,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "fixture",
            ],
        );
    }
    fn add(engine: &Engine, t: &Target, url: &str, agents: &[&str], copy: bool) {
        let mut args = vec!["add".into(), url.into(), "--yes".into(), "--agent".into()];
        args.extend(agents.iter().map(|s| (*s).into()));
        if copy {
            args.push("--copy".into());
        }
        let out = engine.cli(&args, t).unwrap();
        assert!(out.success, "{} {}", out.stdout, out.stderr);
    }
    #[test]
    #[ignore = "Requires SKILLS_SPACE_TEST_OLD_CLI pointing to original 1.7.4"]
    fn upgrade_paths_and_mixed_project_lock_through_desktop_lifecycle() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        let repo = fixture.0.join("source.git");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(project.join(".claude")).unwrap();
        let deep = repo.join("catalog/team/tools/shared/extra/skills/declared");
        source(&repo.join("skills/legacy"), "legacy", "original");
        source(&repo.join("skills/mixed"), "mixed", "same content");
        source(&deep, "declared", "Version 1");
        fs::write(
            repo.join("skills.sh.json"),
            r#"{"paths":["./catalog/team/tools/shared/extra/skills","../outside"]}"#,
        )
        .unwrap();
        let engine = engine(&home);
        let scope = target(&project);
        git(&engine, &repo, &["init", "-q", "-b", "main"]);
        commit(&engine, &repo);
        let url = reqwest::Url::from_file_path(&repo).unwrap().to_string();
        let old = std::env::var("SKILLS_SPACE_TEST_OLD_CLI").unwrap();
        let old_run = |cwd: &Path, args: &[&str]| {
            let result =
                run_process(engine.command(&engine.node, cwd).arg(&old).args(args)).unwrap();
            assert!(result.success, "{} {}", result.stdout, result.stderr);
            result.stdout
        };
        assert_eq!(old_run(&project, &["--version"]).trim(), "1.7.4");
        old_run(
            &project,
            &[
                "add",
                &url,
                "--skill",
                "legacy",
                "--agent",
                "universal",
                "--yes",
            ],
        );
        let lock_path = project.join("skills-lock.json");
        let original_lock = fs::read(&lock_path).unwrap();
        assert_eq!(engine.lock(&scope).unwrap()["version"], 1);
        assert_eq!(check_updates(&engine, &scope).unwrap()[0].status, "current");
        assert_eq!(fs::read(&lock_path).unwrap(), original_lock);

        let preview = inspect(&engine, &url).unwrap();
        assert!(preview.skills.iter().any(|skill| skill.name == "declared"));
        let mut operation = crate::upstream::tests::addition(Path::new(&url), scope.clone(), true);
        operation.skills = vec!["declared".into()];
        operation.source_hashes = Some(
            preview
                .skills
                .into_iter()
                .map(|skill| (skill.name, skill.selection_fingerprint))
                .collect(),
        );
        let result = apply(&engine, &operation).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        assert_eq!(engine.lock(&scope).unwrap()["version"], 2);
        assert_eq!(
            fs::read(project.join(".agents/skills/declared/SKILL.md")).unwrap(),
            fs::read(deep.join("SKILL.md")).unwrap(),
        );

        old_run(
            &project,
            &[
                "add",
                &url,
                "--skill",
                "mixed",
                "--agent",
                "universal",
                "--yes",
            ],
        );
        assert_eq!(engine.lock(&scope).unwrap()["version"], 2);
        let unchanged = check_updates(&engine, &scope).unwrap();
        assert_eq!(unchanged.len(), 3);
        assert!(unchanged.iter().all(|skill| skill.status == "current"));

        source(&deep, "declared", "Version 2");
        commit(&engine, &repo);
        let changed = check_updates(&engine, &scope).unwrap();
        assert_eq!(
            changed
                .iter()
                .find(|skill| skill.skill == "declared")
                .unwrap()
                .status,
            "available"
        );
        operation.action = "update".into();
        operation.source = None;
        operation.source_hashes = None;
        operation.agents.clear();
        let result = apply(&engine, &operation).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        let installed = project.join(".agents/skills/declared");
        assert!(fs::read_to_string(installed.join("SKILL.md"))
            .unwrap()
            .contains("Version 2"));

        fs::remove_dir_all(&installed).unwrap();
        let before_restore = fs::read(&lock_path).unwrap();
        let inventory = engine.inventory(&scope).unwrap();
        assert!(inventory.skills.iter().any(|skill| skill.name == "mixed"));
        let plan = prepare(&engine, &scope).unwrap().plan;
        assert_eq!(fs::read(&lock_path).unwrap(), before_restore);
        let restored = restore(&engine, &plan).unwrap();
        assert!(
            restored.items.iter().all(|item| item.status == "complete"),
            "{} {:?}",
            restored.logs,
            restored.warnings
        );
        assert!(fs::read_to_string(installed.join("SKILL.md"))
            .unwrap()
            .contains("Version 2"));
        assert_eq!(
            engine.lock(&scope).unwrap()["skills"]["declared"]["installMode"],
            "copy"
        );

        operation.action = "remove".into();
        operation.agents = vec!["codex".into(), "claude-code".into()];
        let result = apply(&engine, &operation).unwrap();
        assert_eq!(
            result.items[0].status,
            "complete",
            "{} {}",
            result.logs,
            serde_json::to_string(&result.items[0]).unwrap(),
        );
        assert!(!installed.exists());
        assert!(engine.lock(&scope).unwrap()["skills"]["declared"].is_null());
        assert!(project.join(".agents/skills/legacy/SKILL.md").is_file());
        assert!(project.join(".agents/skills/mixed/SKILL.md").is_file());

        let legacy_project = fixture.0.join("legacy-project");
        fs::create_dir(&legacy_project).unwrap();
        old_run(
            &legacy_project,
            &[
                "add",
                &url,
                "--skill",
                "legacy",
                "mixed",
                "--agent",
                "universal",
                "--yes",
            ],
        );
        let legacy_scope = target(&legacy_project);
        assert_eq!(engine.lock(&legacy_scope).unwrap()["version"], 1);
        operation.target = legacy_scope.clone();
        operation.skills = vec!["legacy".into(), "mixed".into()];
        operation.agents = vec!["codex".into()];
        operation.removals = Some(
            removal_plan(
                &engine,
                &operation,
                &engine.inventory(&legacy_scope).unwrap(),
            )
            .unwrap(),
        );
        let removed = apply(&engine, &operation).unwrap();
        assert!(
            removed.items.iter().all(|item| item.status == "complete"),
            "{}",
            serde_json::to_string(&removed.items).unwrap()
        );
        let lock = engine.lock(&legacy_scope).unwrap();
        assert_eq!(lock["version"], 2);
        assert!(lock["skills"].as_object().unwrap().is_empty());
        assert!(!legacy_project.join(".agents/skills/legacy").exists());
        assert!(!legacy_project.join(".agents/skills/mixed").exists());
    }
    #[test]
    fn reviewed_reinstall_rechecks_local_edits_and_retries_without_full_inventory_prepare() {
        let root = TemporaryDirectory::new().unwrap();
        let home = root.0.join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let project = root.0.join("project");
        fs::create_dir_all(&project).unwrap();
        let original = root.0.join("source");
        source(&original, "reviewed-skill", "source body");
        let engine = engine(&home);
        let t = target(&project);
        add(&engine, &t, &original.to_string_lossy(), &["codex"], true);
        let path = project.join(".agents/skills/reviewed-skill");
        let review = || {
            project_sources::with(&engine, &t, "restore", false, |cache| {
                let prepared = prepare_cached(&engine, &t, cache)?;
                let plan = prepared.plan.clone();
                cache.restoration = Some(prepared);
                Ok(plan)
            })
            .unwrap()
        };
        let first = review();
        fs::write(path.join("note.txt"), "keep concurrent edit").unwrap();
        assert!(restore(&engine, &first).is_err());
        assert_eq!(
            fs::read_to_string(path.join("note.txt")).unwrap(),
            "keep concurrent edit"
        );
        let current = review();
        let result = restore(&engine, &current).unwrap();
        assert!(
            result.items.iter().all(|item| item.status == "complete"),
            "{:?}",
            result.warnings
        );
        assert!(!path.join("note.txt").exists());
        assert!(fs::read_to_string(path.join("SKILL.md"))
            .unwrap()
            .contains("source body"));
        project_sources::cleanup();
    }
    #[test]
    fn batched_observations_match_single_reads_and_detect_restored_content() {
        let root = TemporaryDirectory::new().unwrap();
        fs::create_dir_all(root.0.join("home")).unwrap();
        let e = engine(&root.0.join("home"));
        let dir = root.0.join("skill");
        source(&dir, "fixture", "original");
        let missing = root.0.join("missing");
        let linked = root.0.join("linked");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&dir, &linked).unwrap();
        let paths = vec![dir.clone(), missing, linked];
        let batch = observations(&e, paths.clone());
        for path in &paths {
            assert_eq!(
                batch[&path.to_string_lossy().into_owned()],
                observe(&e, path)
            );
        }
        let original = batch[&dir.to_string_lossy().into_owned()].clone();
        fs::write(dir.join("note.txt"), "local edit").unwrap();
        assert_ne!(
            observations(&e, vec![dir.clone()])[&dir.to_string_lossy().into_owned()],
            original
        );
        fs::remove_file(dir.join("note.txt")).unwrap();
        assert_eq!(
            observations(&e, vec![dir.clone()])[&dir.to_string_lossy().into_owned()],
            original
        );
    }
    #[test]
    fn real_local_restore_supports_sources_created_with_init() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        let output = engine
            .cli(&["init".into(), "local-skill".into()], &t)
            .unwrap();
        assert!(output.success);
        let source_path = project.join("local-skill");
        add(
            &engine,
            &t,
            source_path.to_str().unwrap(),
            &["codex"],
            false,
        );
        fs::remove_dir_all(project.join(".agents/skills/local-skill")).unwrap();
        let plan = prepare(&engine, &t).unwrap().plan;
        assert!(plan.items[0].issue.is_none(), "{:?}", plan.items[0].issue);
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(
            result.items[0].status, "complete",
            "{} {:?}",
            result.logs, result.warnings
        );
        let raw_lock = engine.lock(&t).unwrap();
        let portable = raw_lock["skills"]["local-skill"]["source"]
            .as_str()
            .unwrap();
        assert!(!Path::new(portable).is_absolute());
        assert_eq!(
            fs::canonicalize(t.directory(&engine.home).unwrap().join(portable)).unwrap(),
            fs::canonicalize(&source_path).unwrap()
        );
        let inventory = engine.inventory(&t).unwrap();
        let install_source = inventory.skills[0].install_source.as_deref().unwrap();
        assert!(Path::new(install_source).is_absolute());
        assert_eq!(
            fs::canonicalize(install_source).unwrap(),
            fs::canonicalize(&source_path).unwrap()
        );
        assert_eq!(
            inspect(&engine, install_source).unwrap().skills[0].name,
            "local-skill"
        );
        assert_eq!(
            fs::read(source_path.join("SKILL.md")).unwrap(),
            fs::read(project.join(".agents/skills/local-skill/SKILL.md")).unwrap()
        );
        let skill = &inventory.skills[0];
        let ids = BTreeSet::from([skill.update_origin.as_ref().unwrap().id.clone()]);
        let old = check_selected_updates(&engine, &t, Some(&ids)).unwrap();
        assert_eq!(old[0].status, "current", "{}", old[0].message);
        fs::write(source_path.join("version.txt"), "second").unwrap();
        let change = check_selected_updates(&engine, &t, Some(&ids)).unwrap();
        let mut op = crate::upstream::tests::addition(&source_path, t.clone(), false);
        op.source = None;
        op.action = "update".into();
        op.skills = vec![skill.name.clone()];
        op.agents.clear();
        op.update_selection = Some(crate::upstream::tests::reviewed_update(
            &change[0],
            vec![skill.path.clone()],
        ));
        let result = apply(&engine, &op).unwrap();
        assert_eq!(
            result.items[0].status, "complete",
            "{} {}",
            result.items[0].message, result.logs
        );
        assert_eq!(
            fs::read_to_string(project.join(".agents/skills/local-skill/version.txt")).unwrap(),
            "second"
        );
        assert_eq!(
            engine.lock(&t).unwrap()["skills"]["local-skill"]["source"],
            portable
        );
    }
    #[test]
    fn real_restore_preserves_eve_content_without_standard_name_metadata() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        let local = fixture.0.join("source");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        source(&local, "restore-skill", "one");
        add(&engine, &t, local.to_str().unwrap(), &["codex"], false);
        let eve = project.join("agent/subagents/alpha/skills/manual-eve");
        fs::create_dir_all(&eve).unwrap();
        let content = "---\ndescription: Eve manual document\n---\n# Keep\n";
        fs::write(eve.join("SKILL.md"), content).unwrap();
        fs::remove_dir_all(project.join(".agents/skills/restore-skill")).unwrap();
        let plan = prepare(&engine, &t).unwrap().plan;
        assert!(plan.warnings.is_empty(), "{:?}", plan.warnings);
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(
            result.items[0].status, "complete",
            "{} {:?}",
            result.logs, result.warnings
        );
        assert_eq!(fs::read_to_string(eve.join("SKILL.md")).unwrap(), content);
    }
    #[test]
    fn missing_generic_git_url_is_blocked_without_network_and_credentials_are_not_exposed() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        for source in [
            "owner/repo",
            "https://secret-token@example.invalid/repo.git",
        ] {
            let bytes=serde_json::to_vec(&serde_json::json!({"version":1,"skills":{"skill":{"source":source,"sourceType":"git","computedHash":"0".repeat(64)}}})).unwrap();
            fs::write(project.join("skills-lock.json"), &bytes).unwrap();
            let plan = prepare(&engine, &t).unwrap().plan;
            assert!(plan.items[0].issue.is_some());
            assert!(!serde_json::to_string(&plan)
                .unwrap()
                .contains("secret-token"));
            assert!(restore(&engine, &plan).is_err());
            assert_eq!(fs::read(project.join("skills-lock.json")).unwrap(), bytes);
            assert!(!project.join(".agents").exists());
        }
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "Requires the unpacked companion candidate with its pinned runtime"]
    fn desktop_restore_companion_update_and_desktop_removal_share_project_lock() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let target = target(&project);
        let repo = fixture.0.join("source.git");
        let folder = repo.join("catalog/team/deep/extra/paths/tracked");
        source(&folder, "tracked", "Version A");
        fs::write(
            repo.join("skills.sh.json"),
            r#"{"paths":["./catalog/team/deep/extra/paths"]}"#,
        )
        .unwrap();
        git(&engine, &repo, &["init", "-q", "-b", "main"]);
        commit(&engine, &repo);
        let url = "https://skills-fixture.invalid/team/source.git";
        let local = crate::upstream::tests::file_url(&repo);
        fs::write(
            home.join(".gitconfig"),
            format!("[url \"{local}\"]\n    insteadOf = {url}\n"),
        )
        .unwrap();
        let source_url = format!("{url}#main");
        let inspection = inspect(&engine, &source_url).unwrap();
        let mut op = crate::upstream::tests::addition(Path::new(&source_url), target.clone(), true);
        op.agents = vec!["universal".into()];
        op.skills = vec!["tracked".into()];
        op.source_hashes = Some(
            inspection
                .skills
                .into_iter()
                .map(|s| (s.name, s.selection_fingerprint))
                .collect(),
        );
        let installed = apply(&engine, &op).unwrap();
        assert_eq!(installed.items[0].status, "complete", "{}", installed.logs);
        let path = project.join(".agents/skills/tracked");
        let a = fs::read(path.join("SKILL.md")).unwrap();
        let lock_path = project.join("skills-lock.json");
        let original_lock = fs::read(&lock_path).unwrap();
        fs::remove_dir_all(&path).unwrap();
        source(&folder, "tracked", "Version B");
        commit(&engine, &repo);
        let mut missing = engine.lock(&target).unwrap();
        missing["skills"]["tracked"]["commit"] = "0".repeat(40).into();
        fs::write(&lock_path, serde_json::to_vec(&missing).unwrap()).unwrap();
        let unavailable = prepare(&engine, &target).unwrap().plan;
        assert!(unavailable.items[0].issue.is_some());
        assert!(restore(&engine, &unavailable).is_err());
        assert!(!path.exists());
        assert_eq!(engine.lock(&target).unwrap(), missing);
        fs::write(&lock_path, &original_lock).unwrap();
        let plan = prepare(&engine, &target).unwrap().plan;
        let restored = restore(&engine, &plan).unwrap();
        assert_eq!(restored.items[0].status, "complete", "{}", restored.logs);
        assert_eq!(fs::read(&lock_path).unwrap(), original_lock);
        assert_eq!(fs::read(path.join("SKILL.md")).unwrap(), a);
        fs::create_dir_all(home.join(".claude")).unwrap();
        let module = std::env::var("SKILLS_SPACE_TEST_COMPANION").unwrap();
        let checked = run_process(engine.command(&engine.node, &project).args([
            "--input-type=module", "--eval", r#"
                import assert from "node:assert/strict";
                import { pathToFileURL } from "node:url";
                import { execFileSync } from "node:child_process";
                import { writeFile } from "node:fs/promises";
                const [module, remote, local] = process.argv.slice(1);
                const {managedEntries, managedLifecycle} = await import(pathToFileURL(module));
                const cwd = process.cwd(), target = {path:cwd}, signal = AbortSignal.timeout(30000);
                const git = execFileSync('sh', ['-c','command -v git'], { encoding:'utf8' }).trim();
                await writeFile('git', '#!/bin/sh\nexport GIT_ALLOW_PROTOCOL=file\nexec "' + git +
                  '" -c "url.' + local + '.insteadOf=' + remote + '" "$@"\n', {mode:0o700});
                process.env.PATH = cwd + ':' + process.env.PATH;
                const lifecycle = managedLifecycle((_path, write) => write());
                const old = (await managedEntries(cwd)).tracked;
                assert.equal(old.ref, 'main');
                const [check] = await lifecycle.checkUpdates(target, ['tracked'], signal);
                assert.equal(check.status, 'available');
                assert.equal(check.localState, 'clean');
                const review = await lifecycle.reviewUpdate(target, 'tracked', signal);
                assert.deepEqual(await lifecycle.update(review.token, target), {updated:['tracked'],failed:false});
                const current = (await managedEntries(cwd)).tracked;
                assert.equal(current.ref, 'main');
                assert.notEqual(current.commit, old.commit);
            "#, &module, url, &local,
        ])).unwrap();
        assert!(checked.success, "{}", checked.stderr);
        assert_eq!(
            fs::read(path.join("SKILL.md")).unwrap(),
            fs::read(folder.join("SKILL.md")).unwrap()
        );
        assert_eq!(
            check_updates(&engine, &target).unwrap()[0].status,
            "current"
        );
        assert!(!project.join(".claude/skills/tracked").exists());
        let other = project.join(".hermes/skills/tracked");
        source(&other, "tracked", "Independent");
        let untouched = fs::read(other.join("SKILL.md")).unwrap();
        op.action = "remove".into();
        op.source = None;
        op.source_hashes = None;
        let result = apply(&engine, &op).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        assert!(!path.exists());
        assert!(engine.lock(&target).unwrap()["skills"]["tracked"].is_null());
        assert_eq!(fs::read(other.join("SKILL.md")).unwrap(), untouched);
    }

    #[test]
    fn global_lock_migration_is_read_only_until_the_original_cli_writes() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        fs::create_dir_all(home.join(".agents")).unwrap();
        let engine = engine(&home);
        let scope = crate::upstream::tests::global();
        let lock = engine.lock_path(&scope).unwrap();
        let legacy = br#"{"version":2,"skills":{"legacy":{"source":"owner/repo","sourceType":"github","contentHash":"old"}}}"#;
        fs::write(&lock, legacy).unwrap();
        let migrated = engine.lock(&scope).unwrap();
        assert_eq!(migrated["version"], 3);
        assert_eq!(migrated["skills"]["legacy"]["skillFolderHash"], "");
        assert!(migrated["skills"]["legacy"]["contentHash"].is_null());
        assert_eq!(fs::read(&lock).unwrap(), legacy);
        let folder = fixture.0.join("incoming");
        source(&folder, "fixture-skill", "new");
        let mut op = crate::upstream::tests::addition(&folder, scope.clone(), true);
        op.agents = vec!["universal".into()];
        let added = apply(&engine, &op).unwrap();
        assert_eq!(added.items[0].status, "complete", "{}", added.logs);
        let actual: serde_json::Value = serde_json::from_slice(&fs::read(&lock).unwrap()).unwrap();
        assert_eq!(actual["version"], 3);
        assert_eq!(actual["skills"]["legacy"], migrated["skills"]["legacy"]);
        fs::write(&lock, b"{").unwrap();
        assert!(apply(&engine, &op).is_err());
        assert_eq!(fs::read(&lock).unwrap(), b"{");
    }

    #[test]
    fn git_alias_restore_update_and_remove_stay_in_the_installed_directory() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        let repo = fixture.0.join("source.git");
        let source_dir = repo.join("skills/original");
        source(&source_dir, "original", "Version A");
        git(&engine, &repo, &["init", "-q", "-b", "main"]);
        commit(&engine, &repo);
        let url = "https://skills-fixture.invalid/owner/renamed.git";
        fs::write(
            home.join(".gitconfig"),
            format!(
                "[url \"{}\"]\n    insteadOf = {url}\n",
                crate::upstream::tests::file_url(&repo)
            ),
        )
        .unwrap();
        let source_url = format!("{url}#main");
        let preview = inspection_session::inspect(&engine, &source_url, false, None).unwrap();
        let mut install = crate::upstream::tests::addition(Path::new(&source_url), t.clone(), true);
        install.agents = vec!["universal".into()];
        install.skills = vec!["original".into()];
        install.inspection_session = preview.session_id;
        install.source_hashes = Some(
            preview
                .skills
                .into_iter()
                .map(|s| (s.name, s.selection_fingerprint))
                .collect(),
        );
        install.rename = Some("alternate".into());
        let result = apply(&engine, &install).unwrap();
        assert_eq!(result.items[0].skill, "alternate");
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        let folder = project.join(".agents/skills/alternate");
        let read = || fs::read_to_string(folder.join("SKILL.md")).unwrap();
        let original = read();
        assert!(original.contains("name: alternate"));
        let locked = engine.lock(&t).unwrap();
        fs::remove_dir_all(&folder).unwrap();
        source(&source_dir, "original", "Version B");
        commit(&engine, &repo);
        let plan = prepare(&engine, &t).unwrap().plan;
        assert_eq!(plan.items[0].issue, None);
        assert_eq!(
            plan.items[0].commit.as_deref(),
            locked["skills"]["alternate"]["commit"].as_str()
        );
        let restored = restore(&engine, &plan).unwrap();
        assert_eq!(restored.items[0].status, "complete", "{}", restored.logs);
        assert_eq!(read(), original);
        assert_eq!(engine.lock(&t).unwrap(), locked);
        let checks = check_updates(&engine, &t).unwrap();
        assert_eq!(checks[0].status, "available");
        assert_ne!(checks[0].latest_commit, plan.items[0].commit);
        fs::create_dir_all(home.join(".claude")).unwrap();
        let mut op = crate::upstream::tests::addition(Path::new(url), t.clone(), false);
        op.skills = vec!["alternate".into()];
        op.update_selection = Some(crate::upstream::tests::reviewed_update(
            &checks[0],
            vec![plan.items[0].path.clone()],
        ));
        op.source = None;
        op.agents.clear();
        op.action = "update".into();
        let updated = apply(&engine, &op).unwrap();
        assert_eq!(updated.items[0].status, "complete", "{}", updated.logs);
        assert!(read().contains("Version B"));
        let new_lock = engine.lock(&t).unwrap();
        let entry = &new_lock["skills"]["alternate"];
        assert_eq!(entry["ref"], "main");
        assert_eq!(entry["skillName"], "original");
        assert_ne!(entry["commit"], locked["skills"]["alternate"]["commit"]);
        assert!(!project.join(".agents/skills/original").exists());
        assert!(!project.join(".claude/skills/alternate").exists());
        fs::create_dir_all(home.join(".codex")).unwrap();
        op.agents = vec!["universal".into()];
        op.action = "remove".into();
        op.update_selection = None;
        let removed = apply(&engine, &op).unwrap();
        assert_eq!(removed.items[0].status, "complete", "{}", removed.logs);
        assert!(!folder.exists());
        assert!(engine.lock(&t).unwrap()["skills"]["alternate"].is_null());
    }

    #[test]
    fn install_name_keeps_two_repositories_separate_through_restore_update_and_uninstall() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        let mut config = String::new();
        for team in ["first", "second"] {
            let repo = fixture.0.join(team);
            source(&repo.join("skills/shared"), "shared", team);
            git(&engine, &repo, &["init", "-q", "-b", "main"]);
            commit(&engine, &repo);
            let url = format!("https://skills-fixture.invalid/{team}/skills.git");
            config.push_str(&format!(
                "[url \"{}\"]\n    insteadOf = {url}\n",
                crate::upstream::tests::file_url(&repo)
            ));
            fs::write(home.join(".gitconfig"), &config).unwrap();
            let preview = inspection_session::inspect(&engine, &url, false, None).unwrap();
            let mut op = crate::upstream::tests::addition(Path::new(&url), t.clone(), true);
            op.skills = vec!["shared".into()];
            op.agents = vec!["codex".into()];
            op.inspection_session = preview.session_id;
            op.source_hashes = Some(
                preview
                    .skills
                    .into_iter()
                    .map(|s| (s.name, s.selection_fingerprint))
                    .collect(),
            );
            if team == "second" {
                let first = engine.lock(&t).unwrap();
                assert_eq!(apply(&engine, &op).err().unwrap(), "install-name-occupied");
                op.rename = Some("occupied".into());
                fs::create_dir_all(project.join(".agents/skills/occupied")).unwrap();
                assert_eq!(apply(&engine, &op).err().unwrap(), "install-name-occupied");
                assert_eq!(engine.lock(&t).unwrap(), first);
                op.rename = Some("shared-second".into());
            }
            let result = apply(&engine, &op).unwrap();
            assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        }
        let read = |name: &str| {
            fs::read_to_string(project.join(".agents/skills").join(name).join("SKILL.md")).unwrap()
        };
        let first = read("shared");
        let second = read("shared-second");
        assert!(
            first.contains("first")
                && second.contains("second")
                && second.contains("name: shared-second")
        );
        let lock = engine.lock(&t).unwrap();
        assert_eq!(lock["skills"]["shared-second"]["skillName"], "shared");
        for name in ["shared", "shared-second"] {
            fs::remove_dir_all(project.join(".agents/skills").join(name)).unwrap();
        }
        let plan = prepare(&engine, &t).unwrap().plan;
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(result.items.len(), 2);
        assert!(
            result.items.iter().all(|item| item.status == "complete"),
            "{}",
            result.logs
        );
        assert_eq!(read("shared"), first);
        assert_eq!(read("shared-second"), second);
        assert_eq!(engine.lock(&t).unwrap(), lock);
        let repo = fixture.0.join("second");
        source(&repo.join("skills/shared"), "shared", "revision two");
        commit(&engine, &repo);
        let checks = check_updates(&engine, &t).unwrap();
        assert!(checks
            .iter()
            .any(|item| item.skill == "shared" && item.status == "current"));
        let checked = checks
            .iter()
            .find(|item| item.skill == "shared-second")
            .unwrap();
        assert_eq!(checked.status, "available");
        let mut op = crate::upstream::tests::addition(&repo, t.clone(), true);
        op.skills = vec!["shared-second".into()];
        op.action = "update".into();
        op.source = None;
        op.agents.clear();
        let path = project.join(".agents/skills/shared-second");
        op.update_selection = Some(crate::upstream::tests::reviewed_update(
            checked,
            vec![path.to_string_lossy().into_owned()],
        ));
        let updated = apply(&engine, &op).unwrap();
        assert_eq!(updated.items[0].status, "complete", "{}", updated.logs);
        assert!(read("shared-second").contains("revision two"));
        assert_eq!(read("shared"), first);
        op.action = "remove".into();
        op.agents = vec!["universal".into()];
        op.update_selection = None;
        let removed = apply(&engine, &op).unwrap();
        assert_eq!(removed.items[0].status, "complete", "{}", removed.logs);
        assert!(!path.exists());
        assert_eq!(read("shared"), first);
        assert_eq!(
            engine.lock(&t).unwrap()["skills"]["shared"],
            lock["skills"]["shared"]
        );
    }

    #[test]
    fn real_git_restore_refreshes_shared_content_and_lock_preserving_independent_copy() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        let repo = fixture.0.join("fixture.git");
        source(&repo, "restore-skill", "Version 1");
        git(&engine, &repo, &["init", "-q", "-b", "main"]);
        commit(&engine, &repo);
        let url = reqwest::Url::from_file_path(&repo).unwrap().to_string();
        add(&engine, &t, &url, &["codex", "claude-code"], false);
        add(&engine, &t, &url, &["continue"], true);
        let copy = project.join(".continue/skills/restore-skill/SKILL.md");
        let copy_before = fs::read(&copy).unwrap();
        fs::remove_dir_all(project.join(".agents/skills/restore-skill")).unwrap();
        source(&repo, "restore-skill", "Version 2");
        commit(&engine, &repo);
        let plan = prepare(&engine, &t).unwrap().plan;
        assert!(plan.items[0].issue.is_none());
        assert!(plan.items[0]
            .affected_agents
            .contains(&"claude-code".into()));
        assert_eq!(plan.items[0].source_hash, plan.items[0].recorded_hash);
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(
            result.items[0].status, "complete",
            "{} {:?}",
            result.logs, result.warnings
        );
        assert!(!result.items[0].lock_changed);
        assert_eq!(check_updates(&engine, &t).unwrap()[0].status, "available");
        assert!(
            fs::read_to_string(project.join(".agents/skills/restore-skill/SKILL.md"))
                .unwrap()
                .contains("Version 1")
        );
        assert_eq!(fs::read(copy).unwrap(), copy_before);
        assert!(project
            .join(".claude/skills/restore-skill/SKILL.md")
            .is_file());
        assert!(!home.join(".agents/skills/restore-skill").exists());
    }
    #[test]
    fn mixed_restore_preserves_gitignore_and_declines_extra_remote_requests() {
        let fixture = TemporaryDirectory::new().unwrap();
        let project = fixture.0.join("project");
        let home = fixture.0.join("home");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&home).unwrap();
        let e = engine(&home);
        let t = target(&project);
        let local = project.join("local");
        source(&local, "local-skill", "local");
        add(&e, &t, local.to_str().unwrap(), &["codex"], false);
        source(&project.join("node_modules/pkg"), "pkg-skill", "dep");
        let args = [
            "sync",
            "--copy",
            "--no-cleanup",
            "--no-remote",
            "--no-gitignore",
            "--yes",
            "--agent",
            "universal",
        ]
        .map(String::from);
        let out = e.cli(&args, &t).unwrap();
        assert!(out.success, "{}", out.stderr);
        fs::remove_dir_all(project.join(".agents/skills")).unwrap();
        fs::write(project.join(".gitignore"), "keep-me\n").unwrap();
        let plan = prepare(&e, &t).unwrap().plan;
        assert_eq!(plan.items.len(), 2);
        let result = restore(&e, &plan).unwrap();
        assert!(
            result.items.iter().all(|item| item.status == "complete"),
            "{} {:?}",
            result.logs,
            result.warnings
        );
        assert_eq!(
            fs::read_to_string(project.join(".gitignore")).unwrap(),
            "keep-me\n"
        );
        fs::write(
            project.join("package.json"),
            r#"{"skills":["example/repo"]}"#,
        )
        .unwrap();
        assert!(node_skills(&e, true, &project).is_err());
    }

    #[test]
    fn real_dependency_restore_lists_extra_skills_and_repairs_missing_targets() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        source(
            &project.join("node_modules/pkg"),
            "locked-dependency",
            "one",
        );
        let sync = engine
            .cli(
                &[
                    "experimental_sync".into(),
                    "--no-frozen-lockfile".into(),
                    "--copy".into(),
                    "--no-cleanup".into(),
                    "--no-remote".into(),
                    "--yes".into(),
                    "--agent".into(),
                    "codex".into(),
                ],
                &t,
            )
            .unwrap();
        assert!(
            sync.success,
            "stdout: {}; stderr: {}",
            sync.stdout, sync.stderr
        );
        fs::remove_dir_all(project.join(".agents/skills/locked-dependency")).unwrap();
        source(
            &project.join("node_modules/@scope/extra/skills/extra"),
            "extra-dependency",
            "two",
        );
        let plan = prepare(&engine, &t).unwrap().plan;
        assert_eq!(plan.items.len(), 2);
        assert!(plan
            .items
            .iter()
            .any(|i| i.additional && i.skill == "extra-dependency"));
        assert!(plan
            .items
            .iter()
            .any(|i| i.skill == "locked-dependency" && i.action == "restore"));
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(
            result
                .items
                .iter()
                .find(|i| i.skill == "locked-dependency")
                .unwrap()
                .status,
            "complete",
            "{}",
            result.logs
        );
        assert_eq!(
            result
                .items
                .iter()
                .find(|i| i.skill == "extra-dependency")
                .unwrap()
                .status,
            "complete",
            "{} {:?}",
            result.logs,
            result.warnings
        );
        let reviewed = prepare(&engine, &t).unwrap().plan;
        let result = restore(&engine, &reviewed).unwrap();
        assert!(
            result.items.iter().all(|i| i.status == "complete"),
            "{} {:?}",
            result.logs,
            result.warnings
        );
        assert!(project
            .join(".agents/skills/locked-dependency/SKILL.md")
            .is_file());
    }
    #[test]
    fn invalid_lock_and_changed_lock_are_not_executed() {
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let engine = engine(&home);
        let t = target(&project);
        assert!(prepare(
            &engine,
            &Target {
                host: "remote".into(),
                ..t.clone()
            }
        )
        .is_err());
        assert!(prepare(&engine, &t).is_err());
        for value in [
            "{",
            "{\"version\":3,\"skills\":{\"x\":{}}}",
            "{\"version\":1,\"skills\":{}}",
        ] {
            fs::write(project.join("skills-lock.json"), value).unwrap();
            assert!(prepare(&engine, &t).is_err());
        }
        source(&project.join("node_modules/pkg"), "locked", "one");
        let output = engine
            .cli(
                &[
                    "experimental_sync".into(),
                    "--no-frozen-lockfile".into(),
                    "--copy".into(),
                    "--no-cleanup".into(),
                    "--no-remote".into(),
                    "--yes".into(),
                    "--agent".into(),
                    "codex".into(),
                ],
                &t,
            )
            .unwrap();
        assert!(
            output.success,
            "stdout: {}; stderr: {}",
            output.stdout, output.stderr
        );
        let plan = prepare(&engine, &t).unwrap().plan;
        let path = project.join("skills-lock.json");
        let original = fs::read(&path).unwrap();
        fs::write(&path, [original.clone(), b"\n".to_vec()].concat()).unwrap();
        assert!(restore(&engine, &plan).is_err());
        assert!(project.join(".agents/skills/locked/SKILL.md").is_file());
        fs::write(&path, original).unwrap();
        let installed = project.join(".agents/skills/locked/SKILL.md");
        let installed_bytes = fs::read(&installed).unwrap();
        let source_file = project.join("node_modules/pkg/SKILL.md");
        let source_bytes = fs::read(&source_file).unwrap();
        fs::write(
            &source_file,
            [source_bytes.clone(), b"\nSource changed\n".to_vec()].concat(),
        )
        .unwrap();
        assert!(restore(&engine, &plan).is_err());
        assert_eq!(fs::read(&installed).unwrap(), installed_bytes);
        fs::write(&source_file, source_bytes).unwrap();
        fs::write(
            &installed,
            [installed_bytes.clone(), b"\nLocal edit\n".to_vec()].concat(),
        )
        .unwrap();
        assert!(restore(&engine, &plan).is_err());
        fs::write(&installed, installed_bytes).unwrap();
        let mut changed = plan.clone();
        changed.items[0].path = home.join("outside").to_string_lossy().into_owned();
        assert!(restore(&engine, &changed).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn partial_actual_state_is_reported_per_skill_even_with_zero_exit() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = TemporaryDirectory::new().unwrap();
        let home = fixture.0.join("home");
        let project = fixture.0.join("project");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&project).unwrap();
        let mut engine = engine(&home);
        let t = target(&project);
        source(&project.join("node_modules/first"), "first", "one");
        source(&project.join("node_modules/second"), "second", "two");
        let output = engine
            .cli(
                &[
                    "experimental_sync".into(),
                    "--no-frozen-lockfile".into(),
                    "--copy".into(),
                    "--no-cleanup".into(),
                    "--no-remote".into(),
                    "--yes".into(),
                    "--agent".into(),
                    "codex".into(),
                ],
                &t,
            )
            .unwrap();
        assert!(output.success);
        fs::remove_dir_all(project.join(".agents/skills")).unwrap();
        let script = fixture.0.join("partial-node");
        fs::write(&script,format!("#!/usr/bin/python3\nimport sys, subprocess, shutil\nr = subprocess.run([{}] + sys.argv[1:])\nif len(sys.argv) > 2 and sys.argv[2] == 'sync':\n    shutil.rmtree({}, ignore_errors=True)\n    sys.exit(0)\nsys.exit(r.returncode)\n",serde_json::to_string(&engine.node.to_string_lossy()).unwrap(),serde_json::to_string(&project.join(".agents/skills/second").to_string_lossy()).unwrap())).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        engine.node = script;
        let plan = prepare(&engine, &t).unwrap().plan;
        let result = restore(&engine, &plan).unwrap();
        assert_eq!(
            result
                .items
                .iter()
                .find(|i| i.skill == "first")
                .unwrap()
                .status,
            "complete",
            "{} {:?}",
            result.logs,
            result.warnings
        );
        assert_eq!(
            result
                .items
                .iter()
                .find(|i| i.skill == "second")
                .unwrap()
                .status,
            "failed"
        );
        assert_eq!(
            result
                .items
                .iter()
                .find(|i| i.skill == "second")
                .unwrap()
                .after_kind,
            "missing"
        );
        let failed = result.items.iter().find(|i| i.skill == "second").unwrap();
        assert!(!failed.content_matches);
        assert_eq!(failed.content_state, "missing");
        assert_eq!(failed.lock_state, "matching");
        let first = fs::read(project.join(".agents/skills/first/SKILL.md")).unwrap();
        engine.node = crate::upstream::tests::engine(&home).node;
        let current = prepare(&engine, &t).unwrap().plan;
        let retried = restore(&engine, &current).unwrap();
        assert!(retried
            .items
            .iter()
            .all(|i| i.status == "complete" && i.content_state == "matching"));
        assert_eq!(
            fs::read(project.join(".agents/skills/first/SKILL.md")).unwrap(),
            first
        );
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_restored_content_and_lock_recover_after_permissions_are_fixed() {
        use std::os::unix::fs::PermissionsExt;
        for fault in ["content", "lock"] {
            let fixture = TemporaryDirectory::new().unwrap();
            let home = fixture.0.join("home");
            let project = fixture.0.join("project");
            fs::create_dir_all(&home).unwrap();
            fs::create_dir_all(&project).unwrap();
            let mut e = engine(&home);
            let t = target(&project);
            source(&project.join("node_modules/pkg"), "locked", "one");
            assert!(
                e.cli(
                    &[
                        "experimental_sync".into(),
                        "--no-frozen-lockfile".into(),
                        "--copy".into(),
                        "--no-cleanup".into(),
                        "--no-remote".into(),
                        "--yes".into(),
                        "--agent".into(),
                        "codex".into()
                    ],
                    &t
                )
                .unwrap()
                .success
            );
            let file = project.join(".agents/skills/locked/SKILL.md");
            let lock = project.join("skills-lock.json");
            let blocked = if fault == "content" { &file } else { &lock };
            let reviewed = prepare(&e, &t).unwrap().plan;
            let wrapper = fixture.0.join("fault-node");
            fs::write(&wrapper,format!("#!/usr/bin/python3\nimport os,sys,subprocess\nr=subprocess.run([{}]+sys.argv[1:])\nif len(sys.argv)>2 and sys.argv[2]=='sync': os.chmod({},0)\nsys.exit(r.returncode)\n",serde_json::to_string(&e.node.to_string_lossy()).unwrap(),serde_json::to_string(&blocked.to_string_lossy()).unwrap())).unwrap();
            fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755)).unwrap();
            e.node = wrapper;
            let attempted = restore(&e, &reviewed);
            fs::set_permissions(blocked, fs::Permissions::from_mode(0o600)).unwrap();
            let result = attempted.unwrap();
            assert_ne!(result.items[0].status, "complete");
            if fault == "content" {
                assert_eq!(result.items[0].content_state, "unreadable");
            } else {
                assert_eq!(result.items[0].lock_state, "unreadable");
            }
            e.node = engine(&home).node;
            let reviewed = prepare(&e, &t).unwrap().plan;
            let retried = restore(&e, &reviewed).unwrap();
            assert_eq!(
                retried.items[0].status, "complete",
                "{fault}: {}",
                retried.logs
            );
        }
    }
}
