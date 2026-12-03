use super::*;

#[derive(Deserialize, Serialize)]
struct Removal {
    title: String,
    roots: Vec<PathBuf>,
    #[serde(default)]
    links: BTreeSet<PathBuf>,
    #[serde(default)]
    unchecked: BTreeSet<PathBuf>,
}

fn inspect_location(dir: &Path, plan: &mut Removal) {
    let inside = |path: &Path| plan.roots.iter().any(|root| path.starts_with(root));
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(_) => {
            plan.unchecked.insert(dir.to_owned());
            return;
        }
    };
    if dunce::canonicalize(dir).is_ok_and(|path| inside(&path)) {
        plan.links.insert(dir.to_owned());
        return;
    }
    for entry in entries {
        let Ok(entry) = entry else {
            plan.unchecked.insert(dir.to_owned());
            continue;
        };
        let path = entry.path();
        // Some integrations link the manifest instead of the skill directory.
        for candidate in [path.clone(), path.join("SKILL.md")] {
            match dunce::canonicalize(&candidate) {
                Ok(dest) if inside(&dest) => {
                    plan.links.insert(candidate);
                    break;
                }
                Err(e)
                    if !matches!(
                        e.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                    ) =>
                {
                    plan.unchecked.insert(candidate);
                }
                _ => (),
            }
        }
    }
}

fn review(app: &AppHandle, engine: &Engine, request: &Value) -> Result<Removal, String> {
    let mut plan: Removal = call_helper(engine, "workshop.mjs", &[], request)?;
    let projects = crate::preferences::read(app)?.projects;
    let global = Target {
        host: "local".into(),
        scope: "global".into(),
        project_path: None,
    };
    let targets = std::iter::once(global).chain(projects.into_iter().map(|project| Target {
        host: "local".into(),
        scope: "project".into(),
        project_path: Some(project.path),
    }));
    let mut locations = BTreeSet::new();
    for target in targets {
        match engine.agents(&target) {
            Ok(agents) => {
                for agent in agents {
                    locations.insert(PathBuf::from(agent.path));
                    locations.extend(agent.additional_paths.into_iter().map(PathBuf::from));
                }
            }
            Err(_) => {
                plan.unchecked.insert(
                    target
                        .project_path
                        .map(PathBuf::from)
                        .unwrap_or_else(|| engine.home.clone()),
                );
            }
        }
    }
    for dir in locations {
        inspect_location(&dir, &mut plan);
    }
    Ok(plan)
}

// Keep related rounds together so a failed Trash operation can restore the whole creation.
fn trash_creation(
    roots: &[PathBuf],
    trash: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let first = roots.first().ok_or("Missing workshop directory.")?;
    if roots.len() == 1 {
        return trash(first);
    }
    let base = first
        .parent()
        .and_then(Path::parent)
        .ok_or("Invalid workshop directory.")?;
    let group = base.join(format!(
        "Workshop-{}",
        first
            .file_name()
            .ok_or("Missing workshop identity.")?
            .to_string_lossy()
    ));
    fs::create_dir(&group).map_err(|e| format!("Cannot prepare workshop removal: {e}"))?;
    let mut moved = Vec::new();
    let result = (|| {
        for path in roots {
            let destination = group.join(path.file_name().ok_or("Invalid workshop directory.")?);
            fs::rename(path, &destination).map_err(|e| e.to_string())?;
            moved.push((path, destination));
        }
        trash(&group)
    })();
    if let Err(reason) = result {
        for (path, staged) in moved.iter().rev() {
            fs::rename(staged, path).map_err(|e| {
                format!(
                    "{reason}. Recover the remaining folders from {}: {e}",
                    group.display()
                )
            })?;
        }
        fs::remove_dir(&group).map_err(|e| e.to_string())?;
        return Err(reason);
    }
    Ok(())
}

pub(super) fn handle(app: &AppHandle, action: &str, input: Value) -> Result<Value, String> {
    let reviewed = input.get("reviewed").cloned();
    let (engine, request) = request(app, "removal-roots", input)?;
    let plan = review(app, &engine, &request)?;
    let current = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
    if action == "review-deletion" {
        return Ok(current);
    }
    if reviewed.as_ref() != Some(&current) {
        return Err("Workshop deletion scope changed. Review it again.".into());
    }
    trash_creation(&plan.roots, pi_removal::system_trash)?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workshop_removal_restores_rounds_if_trash_fails() {
        let base = std::env::temp_dir().join(format!(
            "skills-space-workshop-remove-{}",
            std::process::id()
        ));
        let roots: Vec<_> = ["original", "round"]
            .iter()
            .map(|id| base.join("drafts").join(id))
            .collect();
        for root in &roots {
            fs::create_dir_all(root).unwrap();
        }
        let checked = trash_creation(&roots, |group| {
            assert!(group.join("original").is_dir() && group.join("round").is_dir());
            Err("Trash unavailable".into())
        });
        assert!(checked.is_err() && roots.iter().all(|root| root.exists()));
        #[cfg(unix)]
        {
            let agents = base.join("agent-skills");
            fs::create_dir(&agents).unwrap();
            std::os::unix::fs::symlink(&roots[0], agents.join("skill")).unwrap();
            let mut plan = Removal {
                title: String::new(),
                roots: roots
                    .iter()
                    .map(|p| dunce::canonicalize(p).unwrap())
                    .collect(),
                links: Default::default(),
                unchecked: Default::default(),
            };
            inspect_location(&agents, &mut plan);
            assert!(plan.links.contains(&agents.join("skill")));
        }
        trash_creation(&roots, |group| {
            fs::rename(group, base.join("test-trash")).map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(!roots.iter().any(|p| p.exists()));
        fs::remove_dir_all(base).unwrap();
    }
}
