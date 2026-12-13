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
fn safe_parent(root: &Path, path: &Path) -> bool {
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
    };
    if !safe_parent(root, path)
        || path.file_name() != shared.file_name()
        || skill.issue.is_some()
        || skill.plugin_name.is_some()
        || skill.source_type.as_deref() == Some("local-sync")
        || skill.cli_agents.is_empty()
        || skill.hermes_origin.as_deref() == Some("builtin")
        || skill
            .codex_state
            .as_ref()
            .is_some_and(|s| s.lifecycle_owner != "skills-cli")
        || skill
            .pi_state
            .as_ref()
            .is_some_and(|s| s.origin == "package" || !s.cli_addressable)
        || skill
            .dsh_state
            .as_ref()
            .is_some_and(|s| s.source == "bundled" || !s.cli_addressable)
        || skill.agents.iter().any(|id| id == "eve")
    {
        return result;
    }
    if path == shared && skill.shared {
        result.action = "shared";
        return result;
    }
    // An old dedicated path of a universal Agent is no longer its write target.
    // Retire that copy instead of leaving two discovery paths for one skill.
    let mut kind = None;
    for agent in inventory
        .agents
        .iter()
        .filter(|a| skill.cli_agents.contains(&a.id))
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
    result.action = kind.unwrap_or("keep");
    result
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
            if agent.global_base.as_deref() == Some("home")
                && agent.project_path == ".agents/skills"
                && agent.global_reads_canonical
            {
                legacy.insert(agent.id, root.join(agent.global_path));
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
        if folder.is_empty()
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
        } else if records.iter().any(|s| {
            s.source.is_some()
                && first.source.is_some()
                && (s.source != first.source
                    || s.source_url != first.source_url
                    || s.install_source != first.install_source)
        }) {
            group.state = "source";
        } else {
            if !entry.is_object() || records.iter().any(|s| !s.cli_managed || s.source.is_none()) {
                group.state = "unknown";
            }
            if let Some(original) = snapshot(Path::new(&first.path)) {
                group.content = revision(&original);
                for location in group.locations.iter_mut().skip(1) {
                    let Some(other) = snapshot(Path::new(&location.path)) else {
                        group.state = "unknown";
                        break;
                    };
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
            }
        }
        // Bind confirmation to every path, the upstream lock, scope and full file contents.
        group.revision = revision(
            &serde_json::to_vec(&(&group, &group.content, target, entry))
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
fn link_directory(source: &Path, path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, path)
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(source, path)
    }
}
fn unlink_owned(path: &Path, shared: &Path) -> std::io::Result<()> {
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
fn backup_dir(engine: &Engine, group: &Review) -> Result<PathBuf, String> {
    let home = dunce::canonicalize(&engine.home).map_err(|e| e.to_string())?;
    let backups = home.join(".skills-space/shared-backups");
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let backup = backups.join(format!("{now}-{}", &group.revision[..12]));
    if !safe_parent(&home, &backup) {
        return Err("Backup directory is redirected".into());
    }
    fs::create_dir_all(&backups)
        .and_then(|_| fs::create_dir(&backup))
        .map_err(|e| e.to_string())?;
    fs::write(
        backup.join("locations.json"),
        serde_json::to_vec_pretty(group).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(backup)
}

fn convert(root: &Path, group: &Review, backup: &Path) -> &'static str {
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
            if !safe_parent(root, path) || !unchanged(path, &group.content) {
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
            if !unchanged(saved, &group.content) {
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
        Ok(())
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

fn consolidate(
    engine: &Engine,
    target: &Target,
    selected: Vec<Selection>,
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
        if let Some(group) = checked
            .iter()
            .find(|g| g.name == result.name && g.state == "ready" && g.revision == choice.revision)
        {
            match backup_dir(engine, group) {
                Ok(backup) => {
                    result.state = convert(&root, group, &backup);
                    result.backup = Some(backup);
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
) -> Result<Vec<Outcome>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        consolidate(&Engine::from_app(&app)?, &target, selected)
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
        consolidate(
            e,
            &global(),
            vec![Selection {
                name: g.name.clone(),
                revision: g.revision.clone(),
            }],
        )
        .unwrap()
        .pop()
        .unwrap()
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
        assert_eq!(plan.state, "ready");
        assert!(plan.locations.iter().any(|p| p.action == "retire"));
        let lock = e.lock(&global()).unwrap();
        let outcome = run(&e, &plan);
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
        let plan = copies(&e, &["claude-code", "windsurf"]);
        assert_eq!(plan.state, "ready");
        assert!(absent(&plan.shared));
        let backup = backup_dir(&e, &plan).unwrap();
        fs::write(
            Path::new(&plan.locations[1].path).join("example.md"),
            "changed",
        )
        .unwrap();
        assert_eq!(
            convert(&dunce::canonicalize(&e.home).unwrap(), &plan, &backup),
            "restored"
        );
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
