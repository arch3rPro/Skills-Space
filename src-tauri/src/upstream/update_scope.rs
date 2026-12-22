//! Bind a checked installation to its lock entry and observed physical placements.
//! The UI sends identifiers and a subset of paths, never a replacement source or target.
use super::*;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Origin {
    pub(super) id: String,
    pub(super) address: String,
    pub(super) kind: String,
    commit: Option<String>,
    #[serde(rename = "ref")]
    reference: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub(super) installation: String,
    pub(super) targets: String,
    pub(super) paths: Vec<String>,
    pub(super) latest_revision: String,
    pub(super) latest_commit: Option<String>,
}

pub(super) fn git_address(entry: &serde_json::Value) -> Option<String> {
    let address = entry["sourceUrl"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| entry["source"].as_str())?;
    match entry["sourceType"].as_str()? {
        "github"
            if !address.contains(':')
                && address.split('/').count() == 2
                && address.split('/').all(|s| {
                    !s.is_empty()
                        && !matches!(s, "." | "..")
                        && s.bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
                }) =>
        {
            Some(format!(
                "https://github.com/{}.git",
                address.trim_end_matches(".git")
            ))
        }
        "github" | "git" | "gitlab" if validate_git_url(address).is_ok() => {
            Some(address.to_owned())
        }
        _ => None,
    }
}

pub(super) fn origin(target: &Target, name: &str, entry: &serde_json::Value) -> Option<Origin> {
    let kind = entry["sourceType"].as_str()?;
    let address = if kind == "well-known" {
        provider::reinstall_source(entry)?
    } else if kind == "local" {
        let path = entry["sourceUrl"]
            .as_str()
            .or_else(|| entry["source"].as_str())?;
        if path.is_empty() || !entry["ref"].is_null() {
            return None;
        }
        let path = Path::new(path);
        if path.is_absolute() {
            path.to_owned()
        } else {
            Path::new(target.project_path.as_deref()?).join(path)
        }
        .to_string_lossy()
        .into_owned()
    } else {
        git_address(entry)?
    };
    let bytes = serde_json::to_vec(&(target, name, entry)).ok()?;
    Some(Origin {
        id: document_diff::revision(&bytes),
        address,
        kind: kind.into(),
        commit: entry["commit"]
            .as_str()
            .filter(|s| is_commit(s))
            .map(str::to_owned),
        reference: entry["ref"].as_str().map(str::to_owned),
    })
}

pub(super) fn targets(inventory: &Inventory, name: &str) -> String {
    let placements: BTreeMap<_, _> = inventory
        .skills
        .iter()
        .filter(|s| s.name == name && s.cli_managed)
        .map(|s| {
            let agents = s
                .cli_agents
                .iter()
                .filter(|id| id.as_str() != dsh::ID)
                .collect::<BTreeSet<_>>();
            (
                &s.path,
                (
                    agents,
                    s.shared,
                    &s.eve_locations,
                    tree_digest(Path::new(&s.path)),
                ),
            )
        })
        .collect();
    document_diff::revision(
        &serde_json::to_vec(&placements).expect("serializable installation paths"),
    )
}

pub(super) fn validate(
    operation: &Operation,
    inventory: &Inventory,
    lock: &serde_json::Value,
) -> Result<(), String> {
    let Some(selection) = &operation.update_selection else {
        return Ok(());
    };
    if operation.action != "update"
        || selection.is_empty()
        || operation.skills.len() != selection.len()
        || !operation.agents.is_empty()
        || operation.sync_origin.is_some()
        || operation.skills.iter().collect::<BTreeSet<_>>().len() != operation.skills.len()
    {
        return Err("Choose checked installations before updating.".into());
    }
    for name in &operation.skills {
        let review = selection.get(name).ok_or("Missing checked installation.")?;
        let origin = origin(&operation.target, name, &lock["skills"][name]);
        let records = inventory
            .skills
            .iter()
            .filter(|s| s.name == *name && s.cli_managed);
        if origin
            .as_ref()
            .is_none_or(|value| value.id != review.installation)
            || review.paths.is_empty()
            || review.targets != targets(inventory, name)
            || review.paths.iter().any(|path| {
                !records.clone().any(|s| {
                    s.updateable
                        && &s.path == path
                        && s.update_origin
                            .as_ref()
                            .is_some_and(|o| o.id == review.installation)
                })
            })
        {
            return Err(format!(
                "Installation or source changed for {name}. Check updates again."
            ));
        }
    }
    Ok(())
}

pub(super) fn check_snapshot(
    selection: &Selection,
    snapshot: &SourceSnapshot,
    entry: &serde_json::Value,
    target: &Target,
) -> Result<(), String> {
    if snapshot.commit != selection.latest_commit
        || !snapshot.hashes.contains(&selection.latest_revision)
        || entry[revision_key(target, entry)]
            .as_str()
            .is_none_or(|current| snapshot.hashes.iter().any(|hash| hash == current))
    {
        return Err("The checked version has changed. Check updates again.".into());
    }
    Ok(())
}

// An Agent filter changes visibility. It cannot turn a displayed physical
// directory into a request for every Agent detected by the CLI.
pub(super) fn install(
    engine: &Engine,
    operation: &Operation,
    inventory: &Inventory,
    lock: &serde_json::Value,
    review: &Selection,
    snapshot: &SourceSnapshot,
    updates: &update_git::Prepared,
) -> Result<ProcessResult, String> {
    let name = &operation.skills[0];
    let entry = &lock["skills"][name];
    let folder = restoration::folder_name(name);
    if folder.is_empty() || targets(inventory, name) != review.targets {
        return Err("Update targets changed. Check updates again.".into());
    }
    let root = operation.target.directory(&engine.home)?;
    let mut agents = BTreeSet::new();
    let mut copy = entry["installMode"] == "copy";
    for path in &review.paths {
        let skill = inventory
            .skills
            .iter()
            .find(|s| s.cli_managed && &s.name == name && &s.path == path)
            .ok_or("The selected installation is missing.")?;
        let matches = |candidate: PathBuf| {
            fs::symlink_metadata(&candidate).is_ok_and(|m| m.is_dir() && !m.is_symlink())
                && dunce::canonicalize(candidate).is_ok_and(|p| p == Path::new(path))
        };
        if skill.shared && matches(root.join(".agents/skills").join(&folder)) {
            agents.insert("universal".to_owned());
        } else if skill.cli_agents.iter().any(|id| id == "eve")
            && eve::recorded_paths(&operation.target, &engine.home, name, lock)
                .into_iter()
                .any(matches)
        {
            agents.insert("eve".to_owned());
        } else {
            let agent = inventory
                .agents
                .iter()
                .find(|agent| {
                    !agent.shared_directory
                        && agent.id != dsh::ID
                        && agent.id != "eve"
                        && skill.cli_agents.contains(&agent.id)
                        && matches(Path::new(&agent.path).join(&folder))
                })
                .ok_or("The selected directory does not match a CLI installation target.")?;
            agents.insert(agent.id.clone());
            copy = true;
        }
    }
    let original = entry["skillName"].as_str().unwrap_or(name);
    if agents.contains("eve")
        && !eve::recorded_paths(&operation.target, &engine.home, name, lock)
            .iter()
            .all(|p| review.paths.iter().any(|path| p == Path::new(path)))
        || !agents.contains("eve") && !entry["subagents"].is_null()
    {
        return Err(
            "Select all recorded Eve locations for this skill to preserve its subagent settings."
                .into(),
        );
    }
    if let Some(commit) = &snapshot.commit {
        if !agents.contains("eve") {
            let mut request = serde_json::json!({
                "scope": operation.target.scope, "source": git_address(entry).ok_or("Missing Git source.")?,
                "commit": commit, "skills": [original], "skillPath": entry["skillPath"],
                "agents": agents, "mode": if copy { "copy" } else { "symlink" },
            });
            if let Some(reference) = entry["ref"].as_str() {
                request["ref"] = reference.into();
            }
            if original != name {
                request["rename"] = serde_json::json!({(original): name});
            }
            let mut command = engine.command(&engine.node, &root);
            updates.configure(engine, &mut command);
            return run_git_transfer(
                command
                    .arg(engine.resources.join("install-reviewed-git.mjs"))
                    .arg(request.to_string()),
                engine.progress.clone(),
            );
        }
    }
    let args = skill_sync::update_args(engine, operation, inventory, entry, Some((agents, copy)))?;
    engine.cli_with_internal(&args, &operation.target, snapshot.internal, Some(updates))
}

pub(super) fn preserved(
    engine: &Engine,
    target: &Target,
    name: &str,
    before: &serde_json::Value,
    after: &serde_json::Value,
    snapshot: &SourceSnapshot,
) -> bool {
    let old = &before["skills"][name];
    let updated = &after["skills"][name];
    origin(target, name, old)
        .zip(origin(target, name, updated))
        .is_some_and(|(a, b)| {
            a.kind == b.kind
                && a.address == b.address
                && a.reference == b.reference
                && b.commit == snapshot.commit
        })
        && before["skills"].as_object().is_some_and(|entries| {
            after["skills"]
                .as_object()
                .is_some_and(|new| new.len() == entries.len())
                && entries.keys().all(|key| {
                    key == name || preserved_lock_entry(engine, target, before, after, key)
                })
        })
}
