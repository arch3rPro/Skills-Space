use super::*;
use crate::preferences::InstallDefaults;

impl Engine {
    pub(super) fn set_install_defaults(&mut self, defaults: Option<InstallDefaults>) {
        self.full_depth = !defaults.as_ref().is_some_and(|d| d.standard_scan);
        self.install_defaults = defaults;
    }

    pub(super) fn filter_install(&self, inspection: &mut Inspection) -> Result<(), String> {
        let Some(defaults) = &self.install_defaults else {
            return Ok(());
        };
        if defaults.exclude.is_empty() {
            return Ok(());
        }
        let names: Vec<_> = inspection.skills.iter().map(|s| &s.name).collect();
        let output = run_process(
            self.command(&self.node, &self.home)
                .arg(self.resources.join("match-skill-exclusions.mjs"))
                .arg(serde_json::json!({"names":names,"patterns":defaults.exclude}).to_string()),
        )?;
        if !output.success {
            return Err("Cannot match skill exclusions.".into());
        }
        let excluded: Vec<String> =
            serde_json::from_str(&output.stdout).map_err(|e| e.to_string())?;
        if !excluded.is_empty() {
            inspection
                .skills
                .retain(|skill| !excluded.contains(&skill.name));
            if inspection.skills.is_empty() {
                return Err("excluded-all".into());
            }
            inspection
                .warnings
                .push(format!("excluded-skills:{}", excluded.len()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upstream::tests::{addition, engine, source};

    #[test]
    fn scan_depth_and_exclusions_follow_app_defaults() {
        let fixture = TemporaryDirectory::new().unwrap();
        let mut e = engine(&fixture.0);
        let repo = fixture.0.join("repo");
        source(&repo, "root");
        source(&repo.join("skills/child"), "child");
        e.set_install_defaults(Some(InstallDefaults {
            standard_scan: true,
            ..Default::default()
        }));
        assert_eq!(
            inspect_with_options(&e, repo.to_str().unwrap(), false)
                .unwrap()
                .skills
                .len(),
            1
        );
        e.set_install_defaults(Some(InstallDefaults {
            exclude: vec!["*".into()],
            ..Default::default()
        }));
        let mut inspection = inspect_with_options(&e, repo.to_str().unwrap(), false).unwrap();
        assert_eq!(inspection.skills.len(), 2);
        assert_eq!(
            e.filter_install(&mut inspection).unwrap_err(),
            "excluded-all"
        );
    }
    #[test]
    fn install_uses_app_filters_and_ignores_project_yaml() {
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
        let yaml = "mode: symlink\nlockfile: false\ngitignore: always\nexclude: ['*']\nagents:\n  include: [claude-code]\n  default: [claude-code]\n";
        fs::write(&file, yaml).unwrap();
        source(&repo.join("skills/fixture-skill"), "fixture-skill");
        source(&repo.join("skills/skip-one"), "skip-one");
        e.set_install_defaults(Some(crate::preferences::InstallDefaults {
            exclude: vec!["skip-*".into()],
            ..Default::default()
        }));
        let mut inspection = inspect_with_options(&e, repo.to_str().unwrap(), false).unwrap();
        e.filter_install(&mut inspection).unwrap();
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
        assert_eq!(inspection.skills[0].name, "fixture-skill");
        let result = apply(&e, &op).unwrap();
        assert_eq!(fs::read_to_string(file).unwrap(), yaml);
        assert_eq!(result.items[0].status, "complete", "{}", result.logs);
        let installed = project.join(".claude/skills/fixture-skill");
        assert!(installed.join("SKILL.md").is_file() && !installed.is_symlink());
        assert!(!project.join(".claude/skills/skip-one").exists());
        assert!(!project.join(".gitignore").exists());
        assert!(e.lock(&target).unwrap()["skills"]["fixture-skill"].is_object());
    }
}
