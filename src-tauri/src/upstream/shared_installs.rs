//! Review physical copies in one CLI scope. Paths and ownership are always derived
//! from native inventory, never from a list of files supplied by the webview.
use super::*;
use document_diff::revision;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    path: String,
    agents: Vec<String>,
    action: &'static str,
    differences: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip)]
    sync_revision: Option<String>,
    #[serde(skip)]
    content: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    name: String,
    shared: PathBuf,
    locations: Vec<Placement>,
    state: &'static str,
    revision: String,
    #[serde(skip)]
    content: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    name: String,
    revision: String,
    #[serde(default)]
    choice: Option<String>,
}
#[derive(Serialize)]
pub struct Outcome {
    name: String,
    state: &'static str,
    backup: Option<PathBuf>,
}

fn absent(path: &Path) -> bool {
    path.symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

// Follow the selected scope root once (e.g. /var -> /private/var), but reject
// redirected installation roots, link chains and non-directory ancestors.
pub(super) fn safe_parent(root: &Path, path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    let Ok(relative) = parent.strip_prefix(root) else {
        return false;
    };
    let mut dir = root.to_owned();
    for part in relative.components() {
        let std::path::Component::Normal(name) = part else {
            return false;
        };
        dir.push(name);
        if !absent(&dir)
            && !dir
                .symlink_metadata()
                .is_ok_and(|m| m.is_dir() && !m.is_symlink())
        {
            return false;
        }
    }
    true
}

fn snapshot(path: &Path) -> Option<Vec<u8>> {
    if path.is_symlink() || !path.join("SKILL.md").is_file() {
        return None;
    }
    signature_profile(path, 3)
}

fn placement(
    root: &Path,
    base: &Path,
    shared: &Path,
    inventory: &Inventory,
    skill: &Skill,
    legacy: &BTreeMap<String, PathBuf>,
) -> Placement {
    let path = Path::new(&skill.path);
    let mut result = Placement {
        path: skill.path.clone(),
        agents: skill.agents.clone(),
        action: "keep",
        differences: vec![],
        reason: None,
        sync_revision: None,
        content: String::new(),
    };
    result.reason = if skill.plugin_name.is_some() {
        Some("plugin")
    } else if skill.hermes_origin.as_deref() == Some("builtin")
        || skill
            .dsh_state
            .as_ref()
            .is_some_and(|s| s.source == "bundled")
    {
        Some("builtin")
    } else if skill.agents.iter().any(|id| id == "eve") {
        Some("eve")
    } else if (skill.cli_agents.is_empty()
        && !skill
            .agents
            .iter()
            .any(|id| legacy.get(id).map(PathBuf::as_path) == path.parent()))
        || skill
            .codex_state
            .as_ref()
            .is_some_and(|s| s.lifecycle_owner != "skills-cli")
        || skill
            .pi_state
            .as_ref()
            .is_some_and(|s| s.origin == "package" || !s.cli_addressable)
        || skill.dsh_state.as_ref().is_some_and(|s| !s.cli_addressable)
    {
        Some("managed")
    } else if skill.issue.is_some() {
        Some("identity")
    } else if !safe_parent(root, path) || path.file_name() != shared.file_name() {
        Some("path")
    } else {
        None
    };
    if result.reason.is_some() {
        return result;
    }
    if path == shared && skill.shared {
        result.action = "shared";
        return result;
    }
    // An old dedicated path of a universal Agent is no longer its write target.
    // Retire that copy instead of leaving two discovery paths for one skill.
    result.reason = Some("path");
    let mut kind = None;
    for agent in inventory
        .agents
        .iter()
        .filter(|a| skill.agents.contains(&a.id))
    {
        let primary = Path::new(&agent.path)
            .strip_prefix(base)
            .ok()
            .map(|p| root.join(p));
        let current = if !agent.shared_directory && primary.as_deref() == path.parent() {
            "link"
        } else if agent.shared_directory
            && legacy.get(&agent.id).map(PathBuf::as_path) == path.parent()
        {
            "retire"
        } else {
            return result;
        };
        if kind.is_some_and(|old| old != current) {
            return result;
        }
        kind = Some(current);
    }
    if let Some(action) = kind {
        result.action = action;
        result.reason = None;
    }
    result
}

// Different discovery paths need not represent duplicate installations.
fn non_duplicate(records: &[&Skill]) -> Option<&'static str> {
    let first = records.first()?;
    let same_directory = dunce::canonicalize(&first.path).is_ok_and(|path| {
        records
            .iter()
            .skip(1)
            .all(|s| dunce::canonicalize(&s.path).is_ok_and(|p| p == path))
    });
    let system_owned = |s: &&Skill| {
        s.codex_state
            .as_ref()
            .is_some_and(|c| matches!(c.origin.as_str(), "system" | "admin" | "plugin"))
            || s.hermes_origin.as_deref() == Some("builtin")
            || s.dsh_state.as_ref().is_some_and(|c| c.source == "bundled")
            || s.pi_state.as_ref().is_some_and(|c| c.origin == "package")
    };
    if same_directory {
        Some("linked")
    } else if records.iter().any(system_owned)
        && records.iter().filter(|s| !system_owned(s)).count() < 2
    {
        Some("separate")
    } else {
        None
    }
}

fn review(
    engine: &Engine,
    target: &Target,
    names: &BTreeSet<String>,
    fresh: bool,
) -> Result<Vec<Review>, String> {
    let base = target.directory(&engine.home)?;
    let root = dunce::canonicalize(&base).map_err(|e| e.to_string())?;
    let inventory = inventory_cache::read(engine, target, None, fresh)?;
    let lock = engine.lock(target)?;
    let mut groups: BTreeMap<&str, Vec<&Skill>> = BTreeMap::new();
    for skill in &inventory.skills {
        if names.contains(&skill.name) {
            groups.entry(&skill.name).or_default().push(skill);
        }
    }
    let mut legacy = BTreeMap::new();
    if target.scope == "global" {
        for agent in agent_definitions(&engine.resources.join("agents.json"))? {
            if agent.global_base.as_deref() == Some("home") && agent.global_reads_canonical {
                if let Some(dir) = agent
                    .legacy_global
                    .iter()
                    .find(|dir| dir.base == "home" && dir.path != ".gemini/config/skills")
                {
                    legacy.insert(agent.id, root.join(&dir.path));
                }
            }
        }
    }
    let mut output = vec![];
    for (name, mut records) in groups {
        records.sort_by_key(|s| (!s.shared, &s.path));
        records.dedup_by_key(|s| &s.path);
        if records.len() < 2 {
            continue;
        }
        let folder = restoration::folder_name(name);
        let shared = root.join(".agents/skills").join(&folder);
        let mut group = Review {
            name: name.into(),
            locations: records
                .iter()
                .map(|s| placement(&root, &base, &shared, &inventory, s, &legacy))
                .collect(),
            shared,
            state: "ready",
            revision: String::new(),
            content: String::new(),
        };
        let first = records[0];
        let entry = &lock["skills"][name];
        let has_shared = group.locations[0].action == "shared";
        for (record, location) in records.iter().zip(&mut group.locations) {
            if record.source_type.as_deref() != Some("local-sync") {
                continue;
            }
            if has_shared && location.action == "link" {
                location.sync_revision = skill_sync::reviewed_copy(
                    engine,
                    target,
                    name,
                    &group.shared,
                    Path::new(&location.path),
                );
            }
            if location.sync_revision.is_none() {
                location.action = "keep";
                location.reason = Some("sync");
            }
        }
        let mut known_sources = records
            .iter()
            .filter(|s| s.source.is_some() && s.source_type.as_deref() != Some("local-sync"));
        let conflict = known_sources.next().is_some_and(|original| {
            known_sources.any(|s| {
                s.source != original.source
                    || s.source_url != original.source_url
                    || s.install_source != original.install_source
            })
        });
        if let Some(state) = non_duplicate(&records) {
            group.state = state;
        } else if folder.is_empty()
            || !restoration::safe_name(&folder)
            || !safe_parent(&root, &group.shared)
            || group.locations.iter().any(|p| p.action == "keep")
            || (!group.locations.iter().any(|p| p.action == "shared") && !absent(&group.shared))
            || lock["skills"].as_object().is_some_and(|entries| {
                entries
                    .keys()
                    .any(|k| k != name && restoration::folder_name(k) == folder)
            })
        {
            group.state = "protected";
        } else if conflict {
            group.state = "source";
        } else {
            if !entry.is_object() || records.iter().any(|s| !s.cli_managed || s.source.is_none()) {
                group.state = "missingSource";
            }
            if let Some(original) = snapshot(Path::new(&first.path)) {
                group.content = revision(&original);
                group.locations[0].content = group.content.clone();
                for location in group.locations.iter_mut().skip(1) {
                    let Some(other) = snapshot(Path::new(&location.path)) else {
                        group.state = "unknown";
                        location.reason = Some("comparison");
                        break;
                    };
                    location.content = revision(&other);
                    if original != other {
                        group.state = "different";
                        if let (Ok(a), Ok(b)) = (
                            document_diff::files(&original),
                            document_diff::files(&other),
                        ) {
                            location.differences = a
                                .keys()
                                .chain(b.keys())
                                .filter(|k| a.get(*k) != b.get(*k))
                                .cloned()
                                .collect::<BTreeSet<_>>()
                                .into_iter()
                                .collect();
                        }
                    }
                }
            } else {
                group.state = "unknown";
                group.locations[0].reason = Some("comparison");
            }
        }
        // Only the user's existing shared-to-copy sync may explicitly resolve
        // differences in favour of the original after explicit confirmation.
        let sync_only = has_shared
            && group
                .locations
                .iter()
                .skip(1)
                .all(|p| p.sync_revision.is_some());
        if sync_only
            && (group.state == "missingSource"
                || group.state == "different"
                    && group
                        .locations
                        .iter()
                        .skip(1)
                        .all(|p| p.content == group.content || !p.differences.is_empty()))
        {
            group.state = "sync";
        }
        let identities: Vec<_> = group
            .locations
            .iter()
            .map(|p| (&p.content, &p.sync_revision))
            .collect();
        group.revision = revision(
            &serde_json::to_vec(&(&group, &group.content, identities, target, entry))
                .map_err(|e| e.to_string())?,
        );
        output.push(group);
    }
    Ok(output)
}

#[tauri::command]
pub async fn upstream_shared_review(
    app: AppHandle,
    target: Target,
    names: BTreeSet<String>,
) -> Result<Vec<Review>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        review(&Engine::from_app(&app)?, &target, &names, false)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn unchanged(path: &Path, expected: &str) -> bool {
    snapshot(path).is_some_and(|bytes| revision(&bytes) == expected)
}
pub(super) fn link_directory(source: &Path, path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, path)
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(source, path)
    }
}
pub(super) fn unlink_owned(path: &Path, shared: &Path) -> std::io::Result<()> {
    if fs::read_link(path)? != shared {
        return Err(std::io::Error::other("Link changed"));
    }
    #[cfg(unix)]
    {
        fs::remove_file(path)
    }
    #[cfg(windows)]
    {
        fs::remove_dir(path)
    }
}
fn prepare_directory(
    engine: &Engine,
    group: &Review,
    keep_backup: bool,
) -> Result<PathBuf, String> {
    let home = dunce::canonicalize(&engine.home).map_err(|e| e.to_string())?;
    let base = home.join(".skills-space");
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let id = format!("{now}-{}", &group.revision[..12]);
    let backup = if keep_backup {
        base.join("shared-backups").join(id)
    } else {
        base.join(format!(".shared-stage-{id}"))
    };
    if !safe_parent(&home, &backup) {
        return Err("Backup directory is redirected".into());
    }
    fs::create_dir_all(backup.parent().ok_or("Invalid staging path")?)
        .and_then(|_| fs::create_dir(&backup))
        .map_err(|e| e.to_string())?;
    fs::write(
        backup.join("locations.json"),
        serde_json::to_vec_pretty(group).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(backup)
}

fn convert(engine: &Engine, root: &Path, group: &Review, backup: &Path) -> &'static str {
    let shared = &group.shared;
    let created = !group.locations.iter().any(|p| p.action == "shared");
    let mut installed = false;
    let mut moved = Vec::new();
    let mut attempt = || -> Result<(), String> {
        if !safe_parent(root, shared) {
            return Err("Shared directory changed".into());
        }
        if created {
            let stage = backup.join("staged");
            skill_sync::copy_directory(Path::new(&group.locations[0].path), &stage)?;
            if !unchanged(&stage, &group.content) || !absent(shared) {
                return Err("Shared target changed".into());
            }
            fs::create_dir_all(shared.parent().ok_or("Invalid shared path")?)
                .map_err(|e| e.to_string())?;
            fs::rename(stage, shared).map_err(|e| e.to_string())?;
            installed = true;
        }
        if !unchanged(shared, &group.content) {
            return Err("Shared contents changed".into());
        }
        for (index, location) in group.locations.iter().enumerate() {
            if location.action == "shared" {
                continue;
            }
            let path = Path::new(&location.path);
            let saved = backup.join(index.to_string());
            if !safe_parent(root, path) || !unchanged(path, &location.content) {
                return Err("Copy changed".into());
            }
            fs::rename(path, &saved).map_err(|e| e.to_string())?;
            moved.push((location, saved, false));
            if location.action == "link" {
                link_directory(shared, path).map_err(|e| e.to_string())?;
                moved.last_mut().unwrap().2 = true;
            }
        }
        for (location, saved, _) in &moved {
            let path = Path::new(&location.path);
            if !unchanged(saved, &location.content) {
                return Err("Backup verification failed".into());
            }
            if !safe_parent(root, path)
                || if location.action == "link" {
                    !path.is_symlink() || dunce::canonicalize(path).as_ref().ok() != Some(shared)
                } else {
                    !absent(path)
                }
            {
                return Err("Association verification failed".into());
            }
        }
        if !unchanged(shared, &group.content) {
            return Err("Shared contents changed".into());
        }
        let links: Vec<_> = group
            .locations
            .iter()
            .filter_map(|p| p.sync_revision.as_deref().map(|id| (p.path.as_str(), id)))
            .collect();
        skill_sync::commit_links(engine, &links)
    };
    if attempt().is_ok() {
        return "complete";
    }
    // Never remove a replacement that appeared while this operation was running.
    let mut restored = true;
    for (location, saved, linked) in moved.into_iter().rev() {
        let path = Path::new(&location.path);
        if !safe_parent(root, path)
            || (!absent(path) && (!linked || unlink_owned(path, shared).is_err()))
            || fs::rename(saved, path).is_err()
        {
            restored = false;
        }
    }
    if installed
        && restored
        && (!safe_parent(root, shared)
            || !unchanged(shared, &group.content)
            || fs::rename(shared, backup.join("staged")).is_err())
    {
        restored = false;
    }
    if restored {
        "restored"
    } else {
        "recovery"
    }
}

// Discard only originals from this operation, after verification and sync commit.
// Never clean up a directory needed for manual recovery.
fn discard_stage(engine: &Engine, group: &Review, stage: &Path, complete: bool) -> bool {
    let Ok(home) = dunce::canonicalize(&engine.home) else {
        return false;
    };
    let manifest = stage.join("locations.json");
    if !safe_parent(&home, &manifest) {
        return false;
    }
    if complete {
        for (index, location) in group.locations.iter().enumerate() {
            if location.action == "shared" {
                continue;
            }
            let saved = stage.join(index.to_string());
            if !unchanged(&saved, &location.content) || fs::remove_dir_all(saved).is_err() {
                return false;
            }
        }
    } else {
        let staged = stage.join("staged");
        if !absent(&staged)
            && (!unchanged(&staged, &group.content) || fs::remove_dir_all(staged).is_err())
        {
            return false;
        }
    }
    fs::remove_file(manifest).is_ok() && fs::remove_dir(stage).is_ok()
}

fn consolidate(
    engine: &Engine,
    target: &Target,
    selected: Vec<Selection>,
    keep_backup: bool,
) -> Result<Vec<Outcome>, String> {
    let _guard = MUTATION
        .try_lock()
        .map_err(|_| "Another change is running.")?;
    let names = selected
        .iter()
        .map(|s| s.name.clone())
        .collect::<BTreeSet<_>>();
    if names.len() != selected.len() || names.is_empty() {
        return Err("Select unique skills.".into());
    }
    let checked = review(engine, target, &names, true)?;
    let root = dunce::canonicalize(target.directory(&engine.home)?).map_err(|e| e.to_string())?;
    let mut results = vec![];
    for choice in selected {
        let mut result = Outcome {
            name: choice.name,
            state: "changed",
            backup: None,
        };
        if let Some(group) = checked.iter().find(|g| {
            g.name == result.name
                && g.revision == choice.revision
                && matches!(
                    (g.state, choice.choice.as_deref()),
                    ("ready", None)
                        | ("missingSource", Some("shareMatching"))
                        | ("sync", Some("useShared"))
                )
        }) {
            match prepare_directory(engine, group, keep_backup) {
                Ok(backup) => {
                    result.state = convert(engine, &root, group, &backup);
                    if keep_backup || result.state == "recovery" {
                        result.backup = Some(backup);
                    } else if !discard_stage(engine, group, &backup, result.state == "complete") {
                        if result.state == "complete" {
                            result.state = "cleanupFailed";
                        }
                        result.backup = Some(backup);
                    }
                }
                Err(_) => result.state = "backupFailed",
            }
        }
        results.push(result);
    }
    Ok(results)
}

#[tauri::command]
pub async fn upstream_consolidate_skills(
    app: AppHandle,
    target: Target,
    selected: Vec<Selection>,
    keep_backup: Option<bool>,
) -> Result<Vec<Outcome>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        consolidate(
            &Engine::from_app(&app)?,
            &target,
            selected,
            keep_backup.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod checks {
    use super::super::tests::{addition, engine, global, TEST_SERIAL};
    use super::*;

    fn copies(e: &Engine, agents: &[&str]) -> Review {
        let src = e.home.join("incoming");
        fs::create_dir_all(&src).unwrap();
        fs::write(
            src.join("SKILL.md"),
            "---\nname: fixture-skill\ndescription: Shared install test\n---\n# Test\n",
        )
        .unwrap();
        fs::write(src.join("example.md"), "original").unwrap();
        let mut op = addition(&src, global(), true);
        op.agents = agents.iter().map(|a| a.to_string()).collect();
        let result = apply(e, &op).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        current(e)
    }
    fn current(e: &Engine) -> Review {
        review(
            e,
            &global(),
            &BTreeSet::from(["fixture-skill".into()]),
            true,
        )
        .unwrap()
        .pop()
        .unwrap()
    }
    fn run(e: &Engine, g: &Review) -> Outcome {
        choose(e, g, None, true)
    }
    fn choose(e: &Engine, g: &Review, choice: Option<&str>, keep_backup: bool) -> Outcome {
        consolidate(
            e,
            &global(),
            vec![Selection {
                name: g.name.clone(),
                revision: g.revision.clone(),
                choice: choice.map(str::to_owned),
            }],
            keep_backup,
        )
        .unwrap()
        .pop()
        .unwrap()
    }
    #[test]
    fn aliases_and_codex_system_skills_are_not_copy_candidates() {
        let dir = TemporaryDirectory::new().unwrap();
        let source = dir.0.join("source");
        let alias = dir.0.join("alias");
        let system = dir.0.join(".system/sample");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&system).unwrap();
        link_directory(&source, &alias).unwrap();
        let entry = |path: &Path| -> Skill {
            serde_json::from_value(serde_json::json!({
                "name":"sample","path":path,"agents":["codex"]
            }))
            .unwrap()
        };
        let original = entry(&source);
        assert_eq!(non_duplicate(&[&original, &entry(&alias)]), Some("linked"));
        let mut builtin = entry(&system);
        assert_eq!(non_duplicate(&[&original, &builtin]), None);
        builtin.codex_state = Some(
            serde_json::from_value(serde_json::json!({
                "origin":"system","runtimeScope":"system","inScope":true,"canToggle":false,
                "needsConfirmation":false,"lifecycleOwner":"external",
                "documentPath":system.join("SKILL.md"),"installationPath":system
            }))
            .unwrap(),
        );
        assert_eq!(non_duplicate(&[&original, &builtin]), Some("separate"));
    }

    #[test]
    fn missing_record_requires_explicit_choice_and_fully_matching_files() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TemporaryDirectory::new().unwrap();
        let e = engine(&dir.0);
        let ready = copies(&e, &["codex", "claude-code"]);
        assert_eq!(ready.state, "ready");
        fs::rename(e.lock_path(&global()).unwrap(), e.home.join("saved-lock")).unwrap();
        let legacy = e.home.join(".cursor/skills/fixture-skill");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        skill_sync::copy_directory(&ready.shared, &legacy).unwrap();
        let untracked = current(&e);
        assert_eq!(untracked.locations.len(), 3);
        assert_eq!(untracked.state, "missingSource");
        assert_eq!(run(&e, &untracked).state, "changed");
        let copy = Path::new(&untracked.locations[1].path);
        fs::create_dir(copy.join("node_modules")).unwrap();
        let partial = current(&e);
        assert_eq!(partial.state, "unknown");
        assert_eq!(partial.locations[1].reason, Some("comparison"));
        assert!(!copy.is_symlink());
        assert_eq!(
            choose(&e, &partial, Some("shareMatching"), false).state,
            "changed"
        );
        fs::remove_dir(copy.join("node_modules")).unwrap();
        let result = choose(&e, &untracked, Some("shareMatching"), false);
        assert!(result.backup.is_none());
        assert!(absent(&e.home.join(".skills-space/shared-backups")));
        assert!(!fs::read_dir(e.home.join(".skills-space"))
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".shared-stage-")));
        assert_eq!(result.state, "complete");
        assert!(copy.is_symlink() && absent(&legacy));
        assert!(absent(&e.lock_path(&global()).unwrap()));
        assert_eq!(
            e.inventory(&global())
                .unwrap()
                .skills
                .iter()
                .filter(|s| s.name == ready.name)
                .count(),
            1
        );
    }

    #[test]
    fn synced_directory_uses_reviewed_source_and_archives_differences() {
        sync_with_differences(true);
    }
    #[test]
    fn synced_directory_discards_differences_only_when_backup_is_declined() {
        sync_with_differences(false);
    }
    fn sync_with_differences(keep_backup: bool) {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TemporaryDirectory::new().unwrap();
        let e = engine(&dir.0);
        let source = e.home.join(".agents/skills/fixture-skill");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("SKILL.md"),
            "---\nname: fixture-skill\ndescription: Test skill\n---\nBody",
        )
        .unwrap();
        let mut op = addition(&source, global(), true);
        op.agents = vec!["hermes-agent".into()];
        op.sync_origin = Some(serde_json::from_value(serde_json::json!({
            "target":global(),"name":"fixture-skill","path":dunce::canonicalize(&source).unwrap()
        })).unwrap());
        op.source_hashes = Some(BTreeMap::from([(
            "fixture-skill".into(),
            Some(revision(&tree_signature(&source).unwrap())),
        )]));
        let result = apply(&e, &op).unwrap();
        assert_eq!(
            result.items[0].status, "complete",
            "{}",
            result.items[0].message
        );
        let dest = e.home.join(".hermes/skills/fixture-skill");
        fs::write(dest.join(".extra"), "one").unwrap();
        let plan = current(&e);
        assert_eq!(plan.state, "sync");
        assert_eq!(plan.locations[1].differences, [".extra"]);
        assert_eq!(run(&e, &plan).state, "changed");
        fs::write(dest.join(".extra"), "two").unwrap();
        assert_eq!(
            choose(&e, &plan, Some("useShared"), keep_backup).state,
            "changed"
        );
        let result = choose(&e, &current(&e), Some("useShared"), keep_backup);
        assert_eq!(result.state, "complete");
        if keep_backup {
            assert_eq!(
                fs::read_to_string(result.backup.unwrap().join("1/.extra")).unwrap(),
                "two"
            );
        } else {
            assert!(result.backup.is_none());
            assert!(absent(&e.home.join(".skills-space/shared-backups")));
        }
        assert!(dest.is_symlink() && absent(&source.join(".extra")));
        let data: serde_json::Value = serde_json::from_slice(
            &fs::read(e.home.join(".skills-space/local-sync.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(data["records"][0]["copy"], false);
        assert_eq!(
            e.inventory(&global())
                .unwrap()
                .skills
                .iter()
                .filter(|s| s.name == plan.name)
                .count(),
            1
        );
    }

    #[test]
    fn physical_copies_detect_supporting_file_changes_and_keep_shared_lock() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TemporaryDirectory::new().unwrap();
        let e = engine(&dir.0);
        let group = copies(&e, &["codex", "claude-code"]);
        assert_eq!(group.state, "ready");
        let claude = e.home.join(".claude/skills/fixture-skill");
        let extra = claude.join("example.md");
        fs::write(&extra, "edited").unwrap();
        assert_eq!(run(&e, &group).state, "changed");
        let different = current(&e);
        assert_eq!(different.state, "different");
        assert_eq!(different.locations[1].differences, ["example.md"]);
        fs::write(&extra, "original").unwrap();
        let legacy = e.home.join(".cursor/skills/fixture-skill");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        skill_sync::copy_directory(&claude, &legacy).unwrap();
        let plan = current(&e);
        // A legacy copy no longer inherits the shared installation's source.
        assert_eq!(plan.state, "missingSource");
        assert!(plan.locations.iter().any(|p| p.action == "retire"));
        let lock = e.lock(&global()).unwrap();
        assert_eq!(run(&e, &plan).state, "changed");
        assert!(legacy.is_dir());
        let outcome = choose(&e, &plan, Some("shareMatching"), true);
        assert_eq!(outcome.state, "complete");
        assert!(outcome.backup.unwrap().join("locations.json").is_file());
        assert!(claude.is_symlink() && absent(&legacy));
        assert_eq!(e.lock(&global()).unwrap(), lock);
        let source = e.home.join("incoming");
        fs::write(source.join("example.md"), "updated").unwrap();
        let update = Operation {
            action: "update".into(),
            agents: vec![],
            source: None,
            ..addition(&source, global(), true)
        };
        let result = apply(&e, &update).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        assert!(claude.is_symlink());
        assert_eq!(fs::read_to_string(extra).unwrap(), "updated");
        assert_eq!(
            e.inventory(&global())
                .unwrap()
                .skills
                .iter()
                .filter(|s| s.name == plan.name)
                .count(),
            1
        );
    }

    #[test]
    fn promote_dedicated_copies_and_roll_back_an_interrupted_conversion() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TemporaryDirectory::new().unwrap();
        let e = engine(&dir.0);
        let plan = copies(&e, &["claude-code", "continue"]);
        assert_eq!(plan.state, "ready");
        assert!(absent(&plan.shared));
        let backup = prepare_directory(&e, &plan, false).unwrap();
        fs::write(
            Path::new(&plan.locations[1].path).join("example.md"),
            "changed",
        )
        .unwrap();
        assert_eq!(
            convert(&e, &dunce::canonicalize(&e.home).unwrap(), &plan, &backup),
            "restored"
        );
        assert!(discard_stage(&e, &plan, &backup, false));
        assert!(absent(&backup));
        assert!(absent(&plan.shared));
        assert!(plan
            .locations
            .iter()
            .all(|p| !Path::new(&p.path).is_symlink()));
        fs::write(
            Path::new(&plan.locations[1].path).join("example.md"),
            "original",
        )
        .unwrap();
        assert_eq!(run(&e, &plan).state, "complete");
        assert!(plan
            .locations
            .iter()
            .all(|p| dunce::canonicalize(&p.path).unwrap() == plan.shared));
    }
}
