use super::*;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallConfig {
    version: Option<String>,
    allowed: Vec<String>,
    excluded: Vec<String>,
    #[serde(default)]
    pub(super) full_depth: bool,
    #[serde(flatten)]
    details: BTreeMap<String, serde_json::Value>,
}

fn read(engine: &Engine, target: &Target, names: &[String]) -> Result<InstallConfig, String> {
    invoke_helper(engine, target, &serde_json::json!(names))
}

fn invoke_helper<T: serde::de::DeserializeOwned>(
    engine: &Engine,
    target: &Target,
    request: &serde_json::Value,
) -> Result<T, String> {
    let cwd = target.directory(&engine.home)?;
    let output = run_process(
        engine
            .command(&engine.node, &cwd)
            .arg(engine.resources.join("inspect-install-config.mjs"))
            .arg(&target.scope)
            .arg(request.to_string()),
    )?;
    if !output.success {
        return Err("Cannot read skills CLI configuration.".into());
    }
    serde_json::from_str(&output.stdout).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn upstream_install_config(
    app: AppHandle,
    target: Target,
) -> Result<InstallConfig, String> {
    tauri::async_runtime::spawn_blocking(move || read(&Engine::from_app(&app)?, &target, &[]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn upstream_edit_install_config(
    app: AppHandle,
    target: Target,
    edit: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if !edit.is_object() || edit.to_string().len() > 14000 {
        return Err("Invalid configuration request.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        invoke_helper(&Engine::from_app(&app)?, &target, &edit)
    })
    .await
    .map_err(|e| e.to_string())?
}

impl Engine {
    pub(super) fn configure_install(
        &mut self,
        target: &Target,
        version: &str,
    ) -> Result<(), String> {
        let config = read(self, target, &[])?;
        if config.version.as_deref() != Some(version) {
            return Err("config-changed".into());
        }
        self.full_depth = config.full_depth;
        self.config_version = config.version;
        Ok(())
    }

    pub(super) fn filter_install(
        &self,
        target: &Target,
        inspection: &mut Inspection,
        agents: &[String],
    ) -> Result<(), String> {
        let Some(version) = &self.config_version else {
            return Ok(());
        };
        let names = inspection
            .skills
            .iter()
            .map(|s| s.name.clone())
            .collect::<Vec<_>>();
        let config = read(self, target, &names)?;
        if config.version.as_ref() != Some(version) {
            return Err("config-changed".into());
        }
        if agents
            .iter()
            .any(|id| !config.allowed.contains(id) && !(id == "universal" && agents.len() > 1))
        {
            return Err("config-agents".into());
        }
        if !config.excluded.is_empty() {
            inspection
                .skills
                .retain(|skill| !config.excluded.contains(&skill.name));
            if inspection.skills.is_empty() {
                return Err("config-excluded".into());
            }
            inspection
                .warnings
                .push(format!("config-excluded:{}", config.excluded.join(", ")));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upstream::tests::{addition, engine, source};
    #[test]
    fn scoped_install_config_filters_and_rejects_stale_review() {
        let fixture = TemporaryDirectory::new().unwrap();
        let mut e = engine(&fixture.0);
        let project = fixture.0.join("project");
        let repo = fixture.0.join("repo");
        fs::create_dir_all(&project).unwrap();
        let target = Target {
            host: "local".into(),
            scope: "project".into(),
            project_path: Some(project.to_string_lossy().into()),
        };
        let file = project.join("skills.config.yaml");
        assert!(read(&e, &target, &[]).unwrap().version.is_none());
        assert!(!file.exists());
        fs::write(
            &file,
            "fullDepth: false\nexclude: ['skip-*']\nagents:\n  exclude: [cursor]\n",
        )
        .unwrap();
        let config = read(&e, &target, &[]).unwrap();
        e.configure_install(&target, config.version.as_deref().unwrap())
            .unwrap();
        source(&repo, "root");
        source(&repo.join("skills/child"), "skip-child");
        let mut preview = inspect_with_options(&e, repo.to_str().unwrap(), false).unwrap();
        assert_eq!(preview.skills.len(), 1);
        assert_eq!(preview.skills[0].name, "root");
        assert_eq!(
            e.filter_install(&target, &mut preview, &["cursor".into()])
                .unwrap_err(),
            "config-agents"
        );
        preview.skills[0].name = "skip-child".into();
        assert_eq!(
            e.filter_install(&target, &mut preview, &[]).unwrap_err(),
            "config-excluded"
        );
        fs::write(&file, "mode: copy\n").unwrap();
        assert_eq!(
            e.filter_install(&target, &mut preview, &[]).unwrap_err(),
            "config-changed"
        );
    }
    #[test]
    fn configured_install_verifies_preview_and_writes_only_selected_paths() {
        let fixture = TemporaryDirectory::new().unwrap();
        let mut e = engine(&fixture.0);
        let project = fixture.0.join("project");
        let repo = fixture.0.join("repo");
        fs::create_dir_all(&project).unwrap();
        let target = Target {
            host: "local".into(),
            scope: "project".into(),
            project_path: Some(project.to_string_lossy().into()),
        };
        let file = project.join("skills.config.yaml");
        let yaml = "mode: symlink\nlockfile: false\ngitignore: always\nexclude: ['skip-*']\nagents:\n  include: [claude-code]\n  default: [claude-code]\n";
        fs::write(&file, yaml).unwrap();
        source(&repo.join("skills/fixture-skill"), "fixture-skill");
        source(&repo.join("skills/skip-one"), "skip-one");
        let config = read(&e, &target, &[]).unwrap();
        e.configure_install(&target, config.version.as_deref().unwrap())
            .unwrap();
        let mut inspection = inspect_with_options(&e, repo.to_str().unwrap(), false).unwrap();
        e.filter_install(&target, &mut inspection, &[]).unwrap();
        assert_eq!(inspection.skills.len(), 1);
        let mut op = addition(&repo, target.clone(), true);
        op.agents = vec!["claude-code".into()];
        op.source_hashes = Some(
            inspection
                .skills
                .iter()
                .map(|s| (s.name.clone(), s.fingerprint.clone()))
                .collect(),
        );
        fs::write(&file, "exclude: ['*']\n").unwrap();
        assert!(matches!(apply(&e,&op),Err(message) if message=="config-changed"));
        assert!(!project.join("skills-lock.json").exists());
        fs::write(&file, yaml).unwrap();
        let result = apply(&e, &op).unwrap();
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        let installed = project.join(".claude/skills/fixture-skill");
        assert!(installed.join("SKILL.md").is_file() && !installed.is_symlink());
        assert!(!project.join(".claude/skills/skip-one").exists());
        assert!(!project.join(".gitignore").exists());
        assert!(e.lock(&target).unwrap()["skills"]["fixture-skill"].is_object());
    }
    #[test]
    fn edit_configuration_uses_the_selected_scope_and_requires_review() {
        use serde_json::{json, Value};
        let fixture = TemporaryDirectory::new().unwrap();
        let e = engine(&fixture.0);
        let project = fixture.0.join("project");
        fs::create_dir(&project).unwrap();
        let target = Target {
            host: "local".into(),
            scope: "project".into(),
            project_path: Some(project.to_string_lossy().into()),
        };
        let global = crate::upstream::tests::global();
        let run = |scope: &Target, data: Value| invoke_helper::<Value>(&e, scope, &data).unwrap();
        let blank = run(&global, json!({"action":"open"}));
        assert_eq!(blank["exists"], false);
        let mut init = json!({"action":"preview","revision":blank["revision"],"changes":{}});
        let ready = run(&global, init.clone());
        assert!(ready["token"].is_string(), "{ready}");
        assert!(!e.home.join(".config/skills").exists());
        init["action"] = json!("save");
        init["token"] = ready["token"].clone();
        assert_eq!(run(&global, init)["saved"], true);
        let global_file = e.home.join(".config/skills/config.yaml");
        let original = fs::read(&global_file).unwrap();
        let local = run(&target, json!({"action":"open"}));
        let mut edit = json!({"action":"preview","revision":local["revision"],"changes":{"mode":"copy","agents.default":["codex"],"fullDepth":"false"}});
        let plan = run(&target, edit.clone());
        assert_eq!(plan["values"]["mode"], "copy", "{plan}");
        assert!(!project.join("skills.config.yaml").exists());
        edit["action"] = json!("save");
        edit["token"] = plan["token"].clone();
        assert_eq!(run(&global, edit.clone())["error"], "changed");
        assert_eq!(run(&target, edit.clone())["saved"], true);
        assert_eq!(run(&target, edit)["error"], "changed");
        assert_eq!(fs::read(global_file).unwrap(), original);
        let config = read(&e, &target, &[]).unwrap();
        assert!(!config.full_depth);
        assert_eq!(config.details["defaults"], json!(["codex"]));
    }
}
