use super::*;

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Repair {
    name: String,
    path: String,
    source: String,
    action: String,
    revision: String,
}

#[derive(Serialize)]
pub struct Report {
    warnings: Vec<String>,
    pub(super) repairs: Vec<Repair>,
    missing: Vec<(String, Option<String>)>,
    pub(in crate::upstream) migrations: Result<Vec<Migration>, String>,
}

#[derive(Serialize, Deserialize, Debug)]
pub(in crate::upstream) struct Migration {
    pub(in crate::upstream) skill: String,
    pub(super) from: String,
    pub(super) to: Option<String>,
    pub(in crate::upstream) kind: Option<String>,
    reason: Option<String>,
}

fn migration_preview(engine: &Engine, target: &Target) -> Result<Vec<Migration>, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Preview {
        dry_run: bool,
        scope: String,
        actions: Vec<Migration>,
        skipped: Vec<Migration>,
    }
    let mut args = vec!["migrate".into(), "--dry-run".into(), "--json".into()];
    if target.scope == "global" {
        args.push("--global".into());
    }
    let output = engine.cli(&args, target)?;
    if !output.success {
        return Err(output.stderr);
    }
    let mut preview: Preview = serde_json::from_str(&output.stdout).map_err(|e| e.to_string())?;
    if !preview.dry_run || preview.scope != target.scope {
        return Err("Invalid migration preview.".into());
    }
    preview.actions.extend(
        preview
            .skipped
            .into_iter()
            .filter(|item| item.reason.as_deref() == Some("conflict")),
    );
    Ok(preview.actions)
}

fn candidate(engine: &Engine, r: &Relation) -> Option<Repair> {
    if r.work.is_some() || r.single_file || r.eve_slot.is_some() {
        return None;
    }
    let path = destination(engine, r).ok()?;
    let source = Path::new(&r.source);
    // A removed installation may still have its former lock identity. Only
    // discard its record when both parents are accessible and neither scope
    // contains an installation. Never resume or undo a pending file write.
    let action = if source_absent(&path)
        && source_absent(source)
        && engine.lock(&r.target).ok()?["skills"]
            .get(&r.name)
            .is_none()
        && engine.lock(&r.source_target).ok()?["skills"]
            .get(&r.name)
            .is_none()
    {
        "forget"
    } else if r.pending.is_some()
        || lock_identity(engine, &r.target, &r.name).ok()? != r.lock_identity
    {
        return None;
    } else if absent(&path) {
        if !source.join("SKILL.md").is_file()
            || source.is_symlink()
            || fingerprint(source).ok()? != r.baseline
        {
            return None;
        }
        if r.copy {
            "copy"
        } else {
            "link"
        }
    } else if verified_link(engine, r)
        && source_absent(source)
        && fs::read_link(&path).ok()? == source
    {
        "clean"
    } else {
        return None;
    };
    Some(Repair {
        name: r.name.clone(),
        path: r.destination.clone(),
        source: r.source.clone(),
        action: action.into(),
        revision: document_diff::revision(&serde_json::to_vec(r).ok()?),
    })
}

fn reinstall_source(entry: &serde_json::Value, root: &Path) -> Option<String> {
    if entry["sourceType"] == "well-known" {
        return provider::reinstall_source(entry);
    }
    let source = entry["sourceUrl"]
        .as_str()
        .or_else(|| entry["source"].as_str())?;
    if source.is_empty() || source.chars().any(char::is_control) {
        return None;
    }
    if entry["sourceType"] == "local" {
        return root.join(source).to_str().map(str::to_owned);
    }
    let parts: Vec<_> = source.split('/').collect();
    let shorthand = parts.len() == 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && !p.starts_with(['.', '-'])
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        });
    if !shorthand && validate_git_url(source).is_err() {
        return None;
    }
    Some(match entry["ref"].as_str() {
        Some(reference) => format!("{source}#{reference}"),
        None => source.to_owned(),
    })
}

// An unmanaged link may only be removed individually. Derive the exact path
// from a configured root and verify the link itself, never a warning string.
fn standalone(
    engine: &Engine,
    target: &Target,
    agents: &[Agent],
    data: &Relations,
    path: &Path,
) -> Option<Repair> {
    let root = target.directory(&engine.home).ok()?;
    if !shared_installs::safe_parent(&root, path)
        || !agents
            .iter()
            .any(|a| a.id != dsh::ID && Some(Path::new(&a.path)) == path.parent())
        || data
            .records
            .iter()
            .any(|r| Path::new(&r.destination) == path)
        || !fs::metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        return None;
    }
    let raw = fs::read_link(path).ok()?;
    let source = path.parent()?.join(&raw);
    if !source_absent(&source) {
        return None;
    }
    let revision = document_diff::revision(&serde_json::to_vec(&(target, path, &raw)).ok()?);
    Some(Repair {
        name: path.file_name()?.to_str()?.into(),
        path: path.to_str()?.into(),
        source: source.to_str()?.into(),
        action: "unlink".into(),
        revision,
    })
}

pub(in crate::upstream) fn report(engine: &Engine, target: &Target) -> Result<Report, String> {
    let inventory = engine.inventory(target)?;
    let mut warnings = inventory.warnings;
    let mut repairs = Vec::new();
    match read(engine) {
        Ok(data) => {
            let mut seen = BTreeSet::new();
            for agent in &inventory.agents {
                if !seen.insert(&agent.path)
                    || !warnings.iter().any(|w| {
                        w.strip_prefix("Broken link: ")
                            .is_some_and(|v| Path::new(v).parent() == Some(Path::new(&agent.path)))
                    })
                {
                    continue;
                }
                if let Ok(entries) = fs::read_dir(&agent.path) {
                    for entry in entries.flatten() {
                        if let Some(plan) =
                            standalone(engine, target, &inventory.agents, &data, &entry.path())
                        {
                            warnings.retain(|w| w != &format!("Broken link: {}", plan.path));
                            repairs.push(plan);
                        }
                    }
                }
            }
            for r in data.records.iter().filter(|r| &r.target == target) {
                if let Some(plan) = candidate(engine, r) {
                    warnings.retain(|w| w != &format!("Broken link: {}", plan.path));
                    repairs.push(plan);
                } else if absent(Path::new(&r.destination)) {
                    warnings.push(format!("Check sync source: {}", r.destination));
                }
            }
        }
        Err(e) => warnings.push(e),
    }
    let mut missing = Vec::new();
    if let Some(entries) = engine.lock(target)?["skills"].as_object() {
        for (name, entry) in entries {
            if !inventory
                .skills
                .iter()
                .any(|s| &s.name == name && s.cli_managed && s.issue.is_none())
            {
                missing.push((
                    name.clone(),
                    reinstall_source(entry, &target.directory(&engine.home)?),
                ));
            }
        }
    }
    Ok(Report {
        warnings,
        repairs,
        missing,
        migrations: migration_preview(engine, target),
    })
}

pub(super) fn apply_repair(engine: &Engine, target: &Target, plan: &Repair) -> Result<(), String> {
    let _guard = record_lock(engine)?;
    let mut data = read(engine)?;
    if plan.action == "unlink" {
        let path = Path::new(&plan.path);
        let raw = fs::read_link(path).map_err(|e| e.to_string())?;
        if standalone(engine, target, &engine.agents(target)?, &data, path).as_ref() != Some(plan) {
            return Err("Link changed. Check again.".into());
        }
        return shared_installs::unlink_owned(path, &raw).map_err(|e| e.to_string());
    }
    let index = data
        .records
        .iter()
        .position(|r| {
            &r.target == target
                && r.destination == plan.path
                && candidate(engine, r).as_ref() == Some(plan)
        })
        .ok_or("Sync record or path changed. Check again.")?;
    let path = Path::new(&plan.path);
    let source = Path::new(&plan.source);
    if plan.action == "forget" {
        data.records.remove(index);
        return save(engine, &data);
    }
    if plan.action == "clean" {
        data.records.remove(index);
        shared_installs::unlink_owned(path, source).map_err(|e| e.to_string())?;
        if let Err(error) = save(engine, &data) {
            if absent(path) {
                shared_installs::link_directory(source, path).map_err(|e| e.to_string())?;
            }
            return Err(error);
        }
        return Ok(());
    }
    let r = &data.records[index];
    let origin = Origin {
        target: r.source_target.clone(),
        path: r.source.clone(),
        name: r.name.clone(),
    };
    origin_record(engine, &origin)?;
    if candidate(engine, r).as_ref() != Some(plan) {
        return Err("Sync source or target changed.".into());
    }
    if r.copy {
        let work = path.with_file_name(format!(
            ".skills-space-repair-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        replace_copy(source, path, &r.baseline, None, &work, &r.baseline, None)
    } else {
        fs::create_dir_all(path.parent().ok_or("Invalid path")?).map_err(|e| e.to_string())?;
        shared_installs::link_directory(source, path).map_err(|e| e.to_string())
    }
}

fn check_scope(app: &AppHandle, target: &Target) -> Result<(), String> {
    if let Some(path) = &target.project_path {
        if !crate::preferences::read(app)?
            .projects
            .iter()
            .any(|p| &p.path == path)
        {
            return Err("Project is no longer configured.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn directory_report(app: AppHandle, target: Target) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_scope(&app, &target)?;
        report(&Engine::from_app(&app)?, &target)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn directory_repair(app: AppHandle, target: Target, plan: Repair) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = MUTATION.try_lock()?;
        check_scope(&app, &target)?;
        apply_repair(&Engine::from_app(&app)?, &target, &plan)
    })
    .await
    .map_err(|e| e.to_string())?
}
