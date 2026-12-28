//! Desktop adaptation of the unmodified skills CLI. No installation logic lives here.
pub mod codex;
pub mod creation;
pub mod dependencies;
mod detection;
pub mod document_diff;
mod downloads;
pub mod dsh;
pub mod eve;
pub mod hermes;
pub mod inspection_session;
pub mod install_config;
mod inventory_cache;
pub mod node_runtime;
pub mod pi;
pub mod pi_removal;
mod plugins;
mod progress;
pub mod project_sources;
mod provider;
use progress::InstallationProgress;
use tauri::ipc::{Channel, JavaScriptChannelId};
pub mod restoration;
pub mod shared_installs;
pub mod skill_sync;
pub mod source_removal;
mod update_git;
mod update_safety;
mod update_scope;
pub mod usage;
pub(crate) mod worker;
pub mod workshop;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

struct MutationLock(Mutex<()>);
struct MutationGuard<'a> {
    _guard: std::sync::MutexGuard<'a, ()>,
}

impl MutationLock {
    fn lock(&self) -> Result<MutationGuard<'_>, String> {
        self.0
            .lock()
            .map(MutationGuard::new)
            .map_err(|error| error.to_string())
    }
    fn try_lock(&self) -> Result<MutationGuard<'_>, String> {
        self.0
            .try_lock()
            .map(MutationGuard::new)
            .map_err(|error| error.to_string())
    }
}

impl<'a> MutationGuard<'a> {
    fn new(guard: std::sync::MutexGuard<'a, ()>) -> Self {
        inventory_cache::mutation_started();
        Self { _guard: guard }
    }
}
impl Drop for MutationGuard<'_> {
    fn drop(&mut self) {
        inventory_cache::mutation_finished();
    }
}
pub(crate) fn install_update(install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let _guard = MUTATION.try_lock()?;
    install()
}
static MUTATION: MutationLock = MutationLock(Mutex::new(()));
pub(super) fn bundled_version(app: &AppHandle) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_slice(
        &fs::read(resource_directory(app)?.join("version.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    value["version"]
        .as_str()
        .map(str::to_owned)
        .ok_or("Bundled CLI version is missing.".into())
}

const VERSION: &str = "1.12.2";

fn resource_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("resources/upstream");
    if bundled.is_dir() {
        Ok(bundled)
    } else if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/upstream"))
    } else {
        Err("Bundled upstream resources are missing.".into())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub host: String,
    pub scope: String,
    pub project_path: Option<String>,
}
impl Target {
    fn directory(&self, home: &Path) -> Result<PathBuf, String> {
        if self.host != "local" {
            return Err("Remote execution is not available in this release.".into());
        }
        match self.scope.as_str() {
            "global" if self.project_path.is_none() => Ok(home.to_path_buf()),
            "project" => {
                let path = PathBuf::from(
                    self.project_path
                        .as_deref()
                        .ok_or("Choose a project directory.")?,
                );
                if !path.is_absolute() || !path.is_dir() {
                    return Err("Project directory must be an existing absolute path.".into());
                }
                dunce::canonicalize(path).map_err(|e| e.to_string())
            }
            _ => Err("Invalid installation scope.".into()),
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectionPath {
    base: String,
    path: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentDefinition {
    id: String,
    name: String,
    project_path: String,
    global_base: Option<String>,
    global_path: String,
    global_reads_canonical: bool,
    #[serde(default)]
    legacy_project: Vec<String>,
    #[serde(default)]
    legacy_global: Vec<DetectionPath>,
    detection_paths: Vec<DetectionPath>,
    detection_dependency: Option<String>,
    #[serde(default)]
    universal_visible: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    id: String,
    name: String,
    path: String,
    directory_exists: bool,
    // Original upstream signal: retained for lifecycle impact analysis.
    detected: bool,
    installation_status: detection::InstallationStatus,
    installation_evidence: Option<String>,
    configuration_directories: Vec<String>,
    shared_directory: bool,
    additional_paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved_skills_path: Option<String>,
    subagents: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    update_origin: Option<update_scope::Origin>,
    #[serde(default)]
    source_type: Option<String>,
    #[serde(default)]
    plugin_name: Option<String>,
    name: String,
    path: String,
    agents: Vec<String>,
    #[serde(default)]
    shared: bool,
    source: Option<String>,
    source_url: Option<String>,
    #[serde(default)]
    description: String,
    #[serde(default)]
    issue: Option<String>,
    #[serde(default)]
    updateable: bool,
    #[serde(default)]
    install_source: Option<String>,
    #[serde(default)]
    eve_locations: Vec<String>,
    #[serde(default)]
    cli_managed: bool,
    #[serde(default)]
    cli_agents: Vec<String>,
    #[serde(default)]
    hermes_origin: Option<String>,
    #[serde(default)]
    hermes_state: Option<hermes::SkillState>,
    #[serde(default)]
    pi_state: Option<pi::SkillState>,
    #[serde(default)]
    dsh_state: Option<dsh::SkillState>,
    #[serde(default)]
    codex_state: Option<codex::SkillState>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    version: String,
    agents: Vec<Agent>,
    skills: Vec<Skill>,
    warnings: Vec<String>,
    dsh: Option<serde_json::Value>,
    codex: Option<codex::Snapshot>,
    pi: Option<pi::Snapshot>,
    hermes: Option<serde_json::Value>,
}

fn agent_definitions(path: &Path) -> Result<Vec<AgentDefinition>, String> {
    type Entries = BTreeMap<PathBuf, (inventory_cache::Stamp, Vec<AgentDefinition>)>;
    static DEFINITIONS: std::sync::LazyLock<Mutex<Entries>> =
        std::sync::LazyLock::new(Default::default);
    let stamp = inventory_cache::Stamp::read(path);
    let mut cache = DEFINITIONS
        .lock()
        .map_err(|_| "Agent definitions are unavailable.")?;
    if let (Some(stamp), Some((observed, definitions))) = (&stamp, cache.get(path)) {
        if stamp == observed {
            return Ok(definitions.clone());
        }
    }
    let definitions: Vec<AgentDefinition> =
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
    if let Some(stamp) = stamp {
        cache.insert(path.into(), (stamp, definitions.clone()));
    }
    Ok(definitions)
}

struct Engine {
    full_depth: bool,
    config_version: Option<String>,
    #[cfg(test)]
    test_trace: Option<PathBuf>,
    node: PathBuf,
    resources: PathBuf,
    home: PathBuf,
    app_cache: Option<PathBuf>,
    isolated: bool,
    progress: Option<Channel<InstallationProgress>>,
}
#[derive(Clone)]
struct ProcessResult {
    success: bool,
    stdout: String,
    stderr: String,
}
fn capture(stream: impl Read) -> String {
    capture_with_limit(stream, 2 * 1024 * 1024)
}
fn capture_with_limit(mut stream: impl Read, limit: usize) -> String {
    let mut captured = Vec::new();
    let mut buf = [0u8; 8192];
    while let Ok(count) = stream.read(&mut buf) {
        if count == 0 {
            break;
        }
        let remaining = limit.saturating_sub(captured.len());
        captured.extend_from_slice(&buf[..count.min(remaining)]);
    }
    String::from_utf8_lossy(&captured).into_owned()
}
fn terminate_process_tree(id: u32) {
    #[cfg(unix)]
    {
        // The spawning commands use a fresh process group whose ID is the child PID.
        if let Ok(pid) = libc::pid_t::try_from(id) {
            if pid > 0 {
                unsafe { libc::kill(-pid, libc::SIGKILL) };
            }
        }
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &id.to_string(), "/T", "/F"])
            .status();
    }
}
fn terminate_process(child: &mut std::process::Child) {
    terminate_process_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
}
// Bound stalled HTTP transfers separately from a large, active Git download.
const GIT_TRANSFER_TIMEOUT: Duration = Duration::from_secs(600);
fn run_git_transfer(
    command: &mut Command,
    progress: Option<Channel<InstallationProgress>>,
) -> Result<ProcessResult, String> {
    command
        .env("GIT_HTTP_LOW_SPEED_LIMIT", "1")
        .env("GIT_HTTP_LOW_SPEED_TIME", "90");
    run_process_with_progress(command, GIT_TRANSFER_TIMEOUT, progress).map_err(|error| {
        if error.starts_with("Operation timed out") {
            "Repository operation exceeded 10 minutes. Refresh actual state before retrying.".into()
        } else {
            error
        }
    })
}
fn run_process(command: &mut Command) -> Result<ProcessResult, String> {
    run_process_with_timeout(command, Duration::from_secs(120))
}
fn run_process_with_timeout(
    command: &mut Command,
    timeout: Duration,
) -> Result<ProcessResult, String> {
    run_process_with_progress(command, timeout, None)
}
fn run_process_with_progress(
    command: &mut Command,
    timeout: Duration,
    progress: Option<Channel<InstallationProgress>>,
) -> Result<ProcessResult, String> {
    run_process_with_output_limit(command, timeout, progress, 2 * 1024 * 1024)
}
fn run_process_with_output_limit(
    command: &mut Command,
    timeout: Duration,
    progress: Option<Channel<InstallationProgress>>,
    stdout_limit: usize,
) -> Result<ProcessResult, String> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("Cannot capture stdout.")?;
    let stderr = child.stderr.take().ok_or("Cannot capture stderr.")?;
    let (send, receive) = std::sync::mpsc::channel();
    let out = send.clone();
    thread::spawn(move || {
        let _ = out.send((true, capture_with_limit(stdout, stdout_limit)));
    });
    thread::spawn(move || {
        let output = match progress {
            Some(channel) => progress::capture_progress(stderr, channel),
            None => capture(stderr),
        };
        let _ = send.send((false, output));
    });
    let deadline = Instant::now() + timeout;
    let id = child.id();
    let (send_status, receive_status) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let status = child.wait();
        if status.is_err() {
            terminate_process(&mut child);
        }
        let _ = send_status.send(status);
    });
    let status = match receive_status.recv_timeout(timeout) {
        Ok(result) => result.map_err(|error| error.to_string())?,
        Err(_) => {
            terminate_process_tree(id);
            return Err("Operation timed out. Refresh actual state before retrying.".into());
        }
    };
    let mut result = ProcessResult {
        success: status.success(),
        stdout: String::new(),
        stderr: String::new(),
    };
    for _ in 0..2 {
        match receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok((true, output)) => result.stdout = output,
            Ok((false, output)) => result.stderr = output,
            Err(_) => {
                terminate_process_tree(id);
                return Err(
                    "Output capture timed out. Refresh actual state before retrying.".into(),
                );
            }
        }
    }
    Ok(result)
}
impl Engine {
    fn from_app(app: &AppHandle) -> Result<Self, String> {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(PathBuf::from)
            .ok_or("Home directory unavailable.")?;
        #[cfg(windows)]
        let home = dunce::canonicalize(home).map_err(|e| e.to_string())?;
        let resources = resource_directory(app)?;
        let node = node_runtime::resolve(app)?;
        Ok(Self {
            #[cfg(test)]
            test_trace: None,
            node,
            resources,
            home,
            app_cache: app.path().app_cache_dir().ok(),
            isolated: false,
            full_depth: true,
            config_version: None,
            progress: None,
        })
    }
    fn command(&self, program: &Path, directory: &Path) -> Command {
        let mut command = Command::new(program);
        #[cfg(test)]
        if let Some(trace) = &self.test_trace {
            command.env("GIT_TRACE", trace);
        }
        command
            .current_dir(directory)
            .env("DISABLE_TELEMETRY", "1")
            .env("SKILLS_NO_CONFIG", "1")
            .env_remove("SKILLS_CONFIG")
            .env("GIT_TERMINAL_PROMPT", "0");
        // Child tools using `env node` must use the runtime selected by the App,
        // including when a Finder launch has no developer tools in PATH.
        if let Some(directory) = self.node.parent() {
            let mut paths = vec![directory.to_path_buf()];
            if let Some(path) = std::env::var_os("PATH") {
                paths.extend(std::env::split_paths(&path));
            }
            if let Ok(path) = std::env::join_paths(paths) {
                command.env("PATH", path);
            }
        }
        if self.isolated {
            for key in [
                "CODEX_HOME",
                "QWEN_HOME",
                "OPENCLAW_HOME",
                "OPENCLAW_STATE_DIR",
                "GH_HOST",
                "CLAUDE_CONFIG_DIR",
                "VIBE_HOME",
                "HERMES_HOME",
                "PI_CODING_AGENT_DIR",
                "DSH_HOME",
                "DSH_AGENTS_HOME",
                "AUTOHAND_HOME",
                "GROK_HOME",
                "SARVAM_HOME",
                "REASONIX_HOME",
                "XDG_CONFIG_HOME",
                "XDG_STATE_HOME",
            ] {
                command.env_remove(key);
            }
            command
                .env("HOME", &self.home)
                .env("USERPROFILE", &self.home);
        }
        command
    }
    fn cli(&self, args: &[String], target: &Target) -> Result<ProcessResult, String> {
        self.cli_with_internal(args, target, false, None)
    }
    fn cli_with_internal(
        &self,
        args: &[String],
        target: &Target,
        internal_update: bool,
        updates: Option<&update_git::Prepared>,
    ) -> Result<ProcessResult, String> {
        let directory = target.directory(&self.home)?;
        let mut command = self.command(&self.node, &directory);
        // The GUI is not the coding Agent that launched it. These pinned upstream
        // context signals would otherwise silently narrow an update's target Agents.
        for key in [
            "AI_AGENT",
            "CURSOR_TRACE_ID",
            "CURSOR_AGENT",
            "CURSOR_EXTENSION_HOST_ROLE",
            "GEMINI_CLI",
            "CODEX_SANDBOX",
            "CODEX_CI",
            "CODEX_THREAD_ID",
            "ANTIGRAVITY_AGENT",
            "AUGMENT_AGENT",
            "OPENCODE_CLIENT",
            "CLAUDECODE",
            "CLAUDE_CODE",
            "CLAUDE_CODE_IS_COWORK",
            "REPL_ID",
            "COPILOT_MODEL",
            "COPILOT_ALLOW_ALL",
            "COPILOT_GITHUB_TOKEN",
        ] {
            command.env_remove(key);
        }
        // Inventory must include installed internal documents. Only a verified internal
        // update opts into upstream's internal discovery; ambient flags never broaden writes.
        if args.first().is_some_and(|arg| {
            arg == "list" || internal_update && matches!(arg.as_str(), "add" | "update")
        }) {
            command.env("INSTALL_INTERNAL_SKILLS", "1");
        } else {
            command.env_remove("INSTALL_INTERNAL_SKILLS");
        }
        if let Some(updates) = updates {
            updates.configure(self, &mut command);
        }
        command
            .arg(self.resources.join("skills/bin/cli.mjs"))
            .args(dsh::cli_args(args));
        if args
            .first()
            .is_some_and(|arg| matches!(arg.as_str(), "add" | "update"))
        {
            run_git_transfer(&mut command, self.progress.clone())
        } else {
            run_process(&mut command)
        }
    }
    fn reasonix_home(&self) -> PathBuf {
        if !self.isolated {
            if let Ok(path) = std::env::var("REASONIX_HOME") {
                if !path.trim().is_empty() {
                    return PathBuf::from(path.trim());
                }
            }
        }
        if cfg!(windows) {
            self.env_home("APPDATA", "AppData/Roaming").join("reasonix")
        } else {
            self.home.join(".reasonix")
        }
    }
    fn agents(&self, target: &Target) -> Result<Vec<Agent>, String> {
        self.agents_observed(target, None)
    }
    fn agents_observed(
        &self,
        target: &Target,
        mut footprint: Option<&mut inventory_cache::Footprint>,
    ) -> Result<Vec<Agent>, String> {
        let directory = target.directory(&self.home)?;
        let definitions_path = self.resources.join("agents.json");
        let definitions = agent_definitions(&definitions_path)?;
        let mut track = |path: PathBuf| {
            if let Some(footprint) = &mut footprint {
                footprint.include(path);
            }
        };
        track(definitions_path);
        track(directory.join("package.json"));
        track(directory.join("agent/subagents"));
        for path in [".openclaw", ".clawdbot", ".moltbot"] {
            track(self.home.join(path));
        }
        let mut result = Vec::new();
        let detection = detection::Detection::new(&self.home, self.isolated);
        detection.track(&mut track);
        for agent in definitions {
            let mut additional_paths = Vec::new();
            let path = if target.scope == "project" {
                directory.join(&agent.project_path)
            } else {
                let Some(base) = agent.global_base.as_deref() else {
                    continue;
                };
                let base = match base {
                    "home" => self.home.clone(),
                    "configHome" => self.env_home("XDG_CONFIG_HOME", ".config"),
                    "codexHome" => self.env_home("CODEX_HOME", ".codex"),
                    "claudeHome" => self.env_home("CLAUDE_CONFIG_DIR", ".claude"),
                    "vibeHome" => self.env_home("VIBE_HOME", ".vibe"),
                    "hermesHome" => self.env_home("HERMES_HOME", ".hermes"),
                    "autohandHome" => self.env_home("AUTOHAND_HOME", ".autohand"),
                    "grokHome" => self.env_home("GROK_HOME", ".grok"),
                    "qwenHome" => self.env_home("QWEN_HOME", ".qwen"),
                    "sarvamHome" => self.env_home("SARVAM_HOME", ".sarvam"),
                    "reasonixHome" => self.reasonix_home(),
                    "openclaw" => [".openclaw", ".clawdbot", ".moltbot"]
                        .iter()
                        .find(|part| self.home.join(part).exists())
                        .map(|part| self.home.join(part))
                        .unwrap_or_else(|| self.home.join(".openclaw")),
                    _ => return Err(format!("Unsupported upstream path base: {base}")),
                };
                // getAgentBaseDir overrides globalSkillsDir for universal Agents.
                if agent.global_reads_canonical {
                    let legacy = base.join(&agent.global_path);
                    track(legacy.clone());
                    if legacy != self.home.join(".agents/skills") && legacy.is_dir() {
                        additional_paths.push(legacy.to_string_lossy().into_owned());
                    }
                    self.home.join(".agents/skills")
                } else {
                    if matches!(agent.id.as_str(), "antigravity" | "antigravity-cli") {
                        let legacy = self.home.join(".gemini").join(&agent.id).join("skills");
                        track(legacy.clone());
                        if legacy.is_dir() {
                            additional_paths.push(legacy.to_string_lossy().into_owned());
                        }
                    }
                    base.join(&agent.global_path)
                }
            };
            let legacy = if target.scope == "project" {
                agent
                    .legacy_project
                    .iter()
                    .filter(|dir| dir.as_str() != "skills")
                    .map(|dir| directory.join(dir))
                    .collect::<Vec<_>>()
            } else {
                agent
                    .legacy_global
                    .iter()
                    .filter_map(|dir| {
                        let base = match dir.base.as_str() {
                            "home" => self.home.clone(),
                            "configHome" => self.env_home("XDG_CONFIG_HOME", ".config"),
                            "codexHome" => self.env_home("CODEX_HOME", ".codex"),
                            "vibeHome" => self.env_home("VIBE_HOME", ".vibe"),
                            "autohandHome" => self.env_home("AUTOHAND_HOME", ".autohand"),
                            "grokHome" => self.env_home("GROK_HOME", ".grok"),
                            "qwenHome" => self.env_home("QWEN_HOME", ".qwen"),
                            "reasonixHome" => self.reasonix_home(),
                            _ => return None,
                        };
                        Some(base.join(&dir.path))
                    })
                    .collect()
            };
            for old in legacy {
                track(old.clone());
                if old != path
                    && old.is_dir()
                    && !additional_paths.contains(&old.to_string_lossy().into_owned())
                {
                    additional_paths.push(old.to_string_lossy().into_owned());
                }
            }
            if agent.id == "fx" {
                let legacy = directory.join(".fx/skills");
                track(legacy.clone());
                if legacy.is_dir() {
                    additional_paths.push(legacy.to_string_lossy().into_owned());
                }
            }
            track(path.clone());
            let mut configuration_directories = Vec::new();
            for probe in &agent.detection_paths {
                let base = match probe.base.as_str() {
                    "home" => self.home.clone(),
                    "cwd" => directory.clone(),
                    "absolute" => PathBuf::new(),
                    "configHome" => self.env_home("XDG_CONFIG_HOME", ".config"),
                    "codexHome" => self.env_home("CODEX_HOME", ".codex"),
                    "claudeHome" => self.env_home("CLAUDE_CONFIG_DIR", ".claude"),
                    "vibeHome" => self.env_home("VIBE_HOME", ".vibe"),
                    "hermesHome" => self.env_home("HERMES_HOME", ".hermes"),
                    "autohandHome" => self.env_home("AUTOHAND_HOME", ".autohand"),
                    "grokHome" => self.env_home("GROK_HOME", ".grok"),
                    "qwenHome" => self.env_home("QWEN_HOME", ".qwen"),
                    "sarvamHome" => self.env_home("SARVAM_HOME", ".sarvam"),
                    "reasonixHome" => self.reasonix_home(),
                    "zedAppDataHome" if !self.isolated => match std::env::var_os("APPDATA") {
                        Some(value) => PathBuf::from(value),
                        None => continue,
                    },
                    "zedFlatpakConfigHome" if !self.isolated => {
                        match std::env::var_os("FLATPAK_XDG_CONFIG_HOME") {
                            Some(value) => PathBuf::from(value),
                            None => continue,
                        }
                    }
                    _ => continue,
                };
                let path = base.join(&probe.path);
                track(path.clone());
                let Ok(metadata) = fs::metadata(&path) else {
                    continue;
                };
                let folder = if metadata.is_dir() {
                    path.as_path()
                } else if let Some(parent) = path.parent() {
                    parent
                } else {
                    continue;
                };
                let folder = folder.to_string_lossy().into_owned();
                if !configuration_directories.contains(&folder) {
                    configuration_directories.push(folder);
                }
            }
            let detected = !configuration_directories.is_empty()
                && agent
                    .detection_dependency
                    .as_ref()
                    .is_none_or(|dependency| {
                        fs::read(directory.join("package.json"))
                            .ok()
                            .and_then(|bytes| {
                                serde_json::from_slice::<serde_json::Value>(&bytes).ok()
                            })
                            .is_some_and(|package| {
                                !package["dependencies"][dependency].is_null()
                                    || !package["devDependencies"][dependency].is_null()
                            })
                    });
            let subagents = if agent.id == "eve" && target.scope == "project" {
                eve::subagents(&directory)?
            } else {
                Vec::new()
            };
            for name in &subagents {
                additional_paths.push(
                    directory
                        .join("agent/subagents")
                        .join(name)
                        .join("skills")
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            // The upstream CLI uses .gemini for lifecycle detection. Antigravity
            // also creates it, so require a Gemini marker for the displayed status.
            let configured = if agent.id == "gemini-cli" && detected {
                let root = self.home.join(".gemini");
                for name in ["settings.json", "GEMINI.md", "skills"] {
                    track(root.join(name));
                }
                root.join("settings.json").is_file()
                    || root.join("GEMINI.md").is_file()
                    || root.join("skills").is_dir()
            } else {
                detected
            };
            if !configured {
                configuration_directories.clear();
            }
            let (mut installation_status, mut installation_evidence) =
                detection.inspect(&agent.id, &agent.name, configured);
            if let Some(dependency) = agent.detection_dependency.as_deref() {
                if let Some(evidence) = detection::dependency_evidence(&directory, dependency) {
                    installation_status = detection::InstallationStatus::Confirmed;
                    installation_evidence = Some(evidence);
                }
            }
            if let Some(evidence) = &installation_evidence {
                track(PathBuf::from(evidence));
            }
            let shared_directory = if target.scope == "project" {
                agent.project_path == ".agents/skills"
            } else {
                agent.global_reads_canonical
            };
            result.push(Agent {
                id: agent.id,
                name: agent.name,
                directory_exists: path.is_dir(),
                detected,
                installation_status,
                installation_evidence,
                configuration_directories,
                shared_directory,
                path: path.to_string_lossy().into_owned(),
                additional_paths,
                resolved_skills_path: None,
                subagents,
            });
        }
        // agy shares Gemini's home and used the IDE's skill directory.
        // Keep the CLI's lifecycle probes intact. Only narrow the displayed evidence.
        use detection::InstallationStatus::{ConfigurationOnly, Confirmed, NotFound};
        if result.iter().any(|a| a.id == "antigravity-cli" && a.installation_status == Confirmed) {
            let root = self.home.join(".gemini");
            for agent in result.iter_mut().filter(|a| a.installation_status == ConfigurationOnly) {
                let distinct = match agent.id.as_str() {
                    "antigravity" => root.join("antigravity-ide").is_dir() || root.join("antigravity").is_dir(),
                    "gemini-cli" => root.join("skills").is_dir(),
                    _ => continue,
                };
                if !distinct {
                    agent.installation_status = NotFound;
                    agent.configuration_directories.clear();
                }
            }
        }
        track(dsh::harness_home(self));
        result.push(dsh::agent(self, target, &detection)?);
        Ok(result)
    }
    fn env_home(&self, name: &str, fallback: &str) -> PathBuf {
        if !self.isolated {
            if let Ok(value) = std::env::var(name) {
                if !value.trim().is_empty() {
                    return PathBuf::from(value.trim());
                }
            }
        }
        self.home.join(fallback)
    }
    fn inventory(&self, target: &Target) -> Result<Inventory, String> {
        self.inventory_observed(target, None, None)
    }
    fn inventory_context(
        &self,
        target: &Target,
        dsh_context_key: Option<&str>,
    ) -> Result<Inventory, String> {
        inventory_cache::read(self, target, dsh_context_key, false)
    }
    fn inventory_observed(
        &self,
        target: &Target,
        dsh_context_key: Option<&str>,
        mut footprint: Option<&mut inventory_cache::Footprint>,
    ) -> Result<Inventory, String> {
        let execution_directory = target.directory(&self.home)?;
        let mut args = vec!["list".into(), "--json".into()];
        if target.scope == "global" {
            args.push("--global".into());
        }
        if let Some(footprint) = &mut footprint {
            footprint.include(self.lock_path(target)?);
            footprint.include(execution_directory.clone());
        }
        let observe_agents = footprint.is_some();
        let (output, mut agents, agent_inputs, hermes_read, pi_read, codex_read, dsh_read) =
            std::thread::scope(|scope| {
                let listed = scope.spawn(|| self.cli(&args, target));
                let agents = scope.spawn(|| {
                    let mut inputs = inventory_cache::Footprint::default();
                    let agents =
                        self.agents_observed(target, observe_agents.then_some(&mut inputs))?;
                    Ok::<_, String>((agents, inputs))
                });
                let hermes = scope.spawn(|| {
                    self.resources
                        .join("inspect-hermes-config.mjs")
                        .is_file()
                        .then(|| hermes::inspect(self, target))
                });
                let pi = scope.spawn(|| {
                    self.resources
                        .join("inspect-pi-skills.mjs")
                        .is_file()
                        .then(|| pi::inspect(self, target))
                });
                let codex = scope.spawn(|| codex::read_snapshot(self, target));
                let dsh = scope.spawn(|| dsh::inspect_context(self, target, dsh_context_key));
                let (agents, inputs) = agents
                    .join()
                    .map_err(|_| "Agent detection stopped unexpectedly.")??;
                Ok::<_, String>((
                    listed
                        .join()
                        .map_err(|_| "Upstream list stopped unexpectedly.")??,
                    agents,
                    inputs,
                    hermes
                        .join()
                        .map_err(|_| "Hermes inspection stopped unexpectedly.")?,
                    pi.join()
                        .map_err(|_| "Pi inspection stopped unexpectedly.")?,
                    codex
                        .join()
                        .map_err(|_| "Codex inspection stopped unexpectedly.")?,
                    dsh.join()
                        .map_err(|_| "DSH inspection stopped unexpectedly.")?,
                ))
            })?;
        if let Some(footprint) = &mut footprint {
            footprint.merge(agent_inputs);
        }
        if !output.success {
            return Err(format!("Upstream list failed: {}", output.stderr));
        }
        let rows: Vec<serde_json::Value> = serde_json::from_str(&output.stdout)
            .map_err(|e| format!("Unsupported upstream list response: {e}"))?;
        // Missing rows are lock records, not installations. Restore and
        // source removal already inspect the lock independently.
        let listed: Vec<Skill> = rows
            .into_iter()
            .filter(|row| !(row["status"] == "missing" && row["path"].is_null()))
            .map(|mut row| {
                if row["agentIds"].is_array() {
                    row["agents"] = row["agentIds"].take();
                }
                serde_json::from_value(row)
            })
            .collect::<Result<_, _>>()
            .map_err(|e| format!("Unsupported upstream list response: {e}"))?;
        let mut warnings = Vec::new();
        let hermes_config = if target.scope == "global" {
            hermes_read
                .as_ref()
                .and_then(|result| result.as_ref().ok())
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default()
        } else {
            hermes::Configuration::default()
        };
        if let Some(agent) = agents.iter_mut().find(|agent| agent.id == "hermes-agent") {
            agent
                .additional_paths
                .extend(hermes_config.directories.clone());
        }
        // iFlow was removed upstream. Keep existing files visible only in inventory.
        let iflow = execution_directory.join(".iflow/skills");
        if let Some(footprint) = &mut footprint {
            footprint.include(iflow.clone());
        }
        if iflow.is_dir() {
            agents.push(Agent {
                id: "iflow-cli".into(),
                name: "iFlow CLI".into(),
                path: iflow.to_string_lossy().into_owned(),
                directory_exists: true,
                detected: false,
                installation_status: detection::InstallationStatus::ConfigurationOnly,
                installation_evidence: None,
                configuration_directories: vec![],
                shared_directory: false,
                additional_paths: vec![],
                resolved_skills_path: None,
                subagents: vec![],
            });
        }
        let mut discovered = BTreeMap::<(bool, String), Vec<PathBuf>>::new();
        let mut observed = BTreeMap::<(String, String), Skill>::new();
        let mut documents = std::collections::BTreeSet::new();
        let mut known_directories = BTreeSet::new();
        let mut seen_documents = BTreeSet::new();
        for agent in agents.iter().filter(|agent| agent.id != dsh::ID) {
            for directory in std::iter::once(&agent.path).chain(&agent.additional_paths) {
                let hermes = agent.id == "hermes-agent";
                discovered
                    .entry((hermes, directory.clone()))
                    .or_insert_with(|| {
                        if known_directories.insert(directory.clone()) {
                            if let Some(footprint) = &mut footprint {
                                footprint.include(PathBuf::from(directory));
                            }
                        }
                        let paths = if hermes {
                            hermes::paths(Path::new(directory), &mut warnings)
                        } else {
                            match fs::read_dir(directory) {
                                Ok(entries) => {
                                    entries.flatten().map(|entry| entry.path()).collect()
                                }
                                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
                                Err(e) => {
                                    warnings.push(format!("{directory}: {e}"));
                                    Vec::new()
                                }
                            }
                        };
                        for path in &paths {
                            if !seen_documents.insert(path.clone()) {
                                continue;
                            }
                            if let Some(footprint) = &mut footprint {
                                footprint.include(path.clone());
                                if path.is_dir() {
                                    footprint.include(path.join("SKILL.md"));
                                }
                            }
                            if path.join("SKILL.md").is_file() {
                                documents.insert(path.to_string_lossy().into_owned());
                            }
                        }
                        paths
                    });
            }
        }
        let paths: Vec<_> = documents.into_iter().collect();
        let mut metadata = self.document_metadata(&paths, footprint.is_some())?;
        let lock = self.lock(target)?;
        let mut indexed = std::collections::HashMap::new();
        for skill in &listed {
            if let Ok(path) = dunce::canonicalize(&skill.path) {
                indexed
                    .entry((skill.name.as_str(), path.to_string_lossy().into_owned()))
                    .or_insert(skill);
            }
        }

        eve::inventory_documents(self, &agents, &lock, &mut metadata, &mut warnings)?;
        let shared_root = execution_directory.join(".agents/skills");
        let mut canonical_paths = BTreeMap::<PathBuf, String>::new();
        // Inspect real Agent paths: upstream list merges same-name skills and reports display names.
        for agent in agents.iter().filter(|agent| agent.id != dsh::ID) {
            for directory in std::iter::once(&agent.path).chain(&agent.additional_paths) {
                for path in discovered
                    .get(&(agent.id == "hermes-agent", directory.clone()))
                    .into_iter()
                    .flatten()
                {
                    if !path.is_dir() {
                        if path.is_symlink() {
                            warnings.push(link_warning(path));
                        }
                        continue;
                    }
                    let key = path.to_string_lossy();
                    let Some(document) = metadata.get(key.as_ref()) else {
                        continue;
                    };
                    let (Some(name), Some(description)) = (&document.name, &document.description)
                    else {
                        warnings.push(format!(
                            "{}: {}",
                            path.display(),
                            document.error.as_deref().unwrap_or("Invalid metadata")
                        ));
                        continue;
                    };
                    let (name, description) = (name.clone(), description.clone());
                    let canonical = if let Some(canonical) = canonical_paths.get(path) {
                        canonical.clone()
                    } else {
                        let canonical = dunce::canonicalize(path)
                            .map_err(|error| error.to_string())?
                            .to_string_lossy()
                            .into_owned();
                        canonical_paths.insert(path.clone(), canonical.clone());
                        canonical
                    };
                    let source = indexed.get(&(name.as_str(), canonical.clone())).copied();
                    let skill = observed
                        .entry((name.clone(), canonical.clone()))
                        .or_insert_with(|| Skill {
                            update_origin: None,
                            source_type: None,
                            plugin_name: None,
                            name,
                            path: canonical,
                            agents: Vec::new(),
                            shared: false,
                            source: source.and_then(|s| s.source.clone()),
                            source_url: source.and_then(|s| s.source_url.clone()),
                            description,
                            issue: None,
                            updateable: false,
                            install_source: None,
                            eve_locations: Vec::new(),
                            cli_managed: false,
                            cli_agents: Vec::new(),
                            hermes_origin: None,
                            hermes_state: None,
                            pi_state: None,
                            dsh_state: None,
                            codex_state: None,
                        });
                    // Extra Hermes roots/categories are visible inventory, not CLI installation targets.
                    let cli_path = agent.id != "iflow-cli"
                        && path.parent() == Some(Path::new(directory))
                        && (directory == &agent.path || agent.id == "eve");
                    if cli_path && !skill.cli_agents.contains(&agent.id) {
                        skill.cli_agents.push(agent.id.clone());
                    }
                    if agent.id == "hermes-agent" {
                        let origin = if directory != &agent.path {
                            "external"
                        } else if target.scope == "global"
                            && skill.source.is_none()
                            && hermes_config.bundled.contains(&skill.name)
                        {
                            "builtin"
                        } else {
                            "local"
                        };
                        if skill.hermes_origin.is_none() || origin == "builtin" {
                            skill.hermes_origin = Some(origin.into());
                        }
                    }
                    // Only a physical entry in the canonical store implies shared availability.
                    // A symlink in an Agent-specific folder remains a separate association.
                    skill.shared |= Path::new(directory) == shared_root;
                    if !skill.agents.contains(&agent.id) {
                        skill.agents.push(agent.id.clone());
                    }
                    if agent.id == "eve" {
                        let slot = if directory == &agent.path {
                            "root".to_string()
                        } else {
                            Path::new(directory)
                                .parent()
                                .and_then(|p| p.file_name())
                                .map(|s| s.to_string_lossy().into_owned())
                                .unwrap_or_default()
                        };
                        if !skill.eve_locations.contains(&slot) {
                            skill.eve_locations.push(slot);
                        }
                    }
                }
            }
        }
        for skill in observed.values_mut() {
            if skill.agents.contains(&"eve".into()) && skill.source.is_none() {
                if eve::recorded_path(target, &self.home, &skill.name, &skill.path, &lock) {
                    skill.source = lock["skills"][&skill.name]["source"]
                        .as_str()
                        .map(str::to_owned);
                    skill.source_url = lock["skills"][&skill.name]["sourceUrl"]
                        .as_str()
                        .map(str::to_owned);
                }
            }
            if skill.source.is_none() && !skill.cli_agents.is_empty() {
                if let Some(record) = listed.iter().find(|record| {
                    if record.name != skill.name || record.source.is_none() {
                        return false;
                    }
                    if let Some(footprint) = &mut footprint {
                        footprint.include_tree(PathBuf::from(&record.path));
                        footprint.include_tree(PathBuf::from(&skill.path));
                    }
                    tree_digest(Path::new(&record.path)).is_some_and(|signature| {
                        tree_digest(Path::new(&skill.path)).as_ref() == Some(&signature)
                    })
                }) {
                    skill.source = record.source.clone();
                    skill.source_url = record.source_url.clone();
                }
            }
        }
        let mut represented: BTreeSet<_> = observed.keys().map(|(name, _)| name.clone()).collect();
        for mut skill in listed {
            if represented.insert(skill.name.clone()) {
                skill.agents = skill
                    .agents
                    .iter()
                    .filter_map(|name| {
                        agents
                            .iter()
                            .find(|agent| &agent.id == name || &agent.name == name)
                            .map(|agent| agent.id.clone())
                    })
                    .collect();
                skill.issue = Some("Metadata or per-target identity could not be fully inspected; this record comes from upstream list.".into());
                skill.description = metadata
                    .get(&skill.path)
                    .and_then(|doc| doc.description.clone())
                    .unwrap_or_default();
                observed.insert((skill.name.clone(), skill.path.clone()), skill);
            }
        }

        for skill in observed.values_mut() {
            if skill.cli_agents.is_empty() {
                skill.source = None;
                skill.source_url = None;
                continue;
            }
            let entry = &lock["skills"][&skill.name];
            skill.cli_managed = skill.source.is_some() && entry.is_object();
            skill.source_type = entry["sourceType"].as_str().map(str::to_owned);
            skill.plugin_name = entry["pluginName"].as_str().map(str::to_owned);
            skill.install_source = entry["sourceUrl"]
                .as_str()
                .or_else(|| entry["source"].as_str())
                .filter(|source| !source.is_empty())
                .map(|source| {
                    let source =
                        if entry["sourceType"] == "local" && !Path::new(source).is_absolute() {
                            execution_directory
                                .join(source)
                                .to_string_lossy()
                                .into_owned()
                        } else {
                            source.to_owned()
                        };
                    match entry["ref"].as_str() {
                        Some(reference) => format!("{source}#{reference}"),
                        None => source,
                    }
                });
            if skill.source_type.as_deref() == Some("well-known") {
                skill.install_source = provider::reinstall_source(entry);
            }
            if skill.cli_managed {
                skill.update_origin = update_scope::origin(target, &skill.name, entry);
            }
            skill.updateable = skill.update_origin.is_some()
                && (entry["sourceType"] == "local"
                    && entry[revision_key(target, entry)]
                        .as_str()
                        .is_some_and(|hash| !hash.is_empty())
                    || entry["sourceType"] == "well-known"
                        && entry["wellKnownDigest"].is_string()
                        && provider::reinstall_source(entry).is_some()
                        && !skill.agents.iter().any(|a| a == "eve")
                    || entry["skillPath"].as_str().is_some_and(|p| !p.is_empty())
                        && matches!(
                            entry["sourceType"].as_str(),
                            Some("github" | "gitlab" | "git")
                        )
                        && (target.scope == "project"
                            || entry["skillFolderHash"]
                                .as_str()
                                .is_some_and(|h| !h.is_empty())));
        }
        let mut inventory = Inventory {
            version: VERSION.into(),
            agents,
            skills: observed.into_values().collect(),
            warnings,
            dsh: None,
            codex: None,
            pi: None,
            hermes: None,
        };
        // Independent read-only probes run together; preserve the original merge
        // order so shared skill ownership and Agent-specific metadata stay intact.
        if let Some(value) = hermes_read {
            hermes::augment_observed(self, target, &mut inventory, value);
        }
        if let Some(value) = pi_read {
            pi::augment_observed(self, target, &mut inventory, value);
        }
        codex::augment_observed(self, target, &mut inventory, codex_read);
        dsh::augment_observed(&mut inventory, dsh_read);
        skill_sync::augment(self, target, &mut inventory);
        Ok(inventory)
    }
}

#[derive(Deserialize)]
struct DocumentMetadata {
    path: String,
    name: Option<String>,
    description: Option<String>,
    #[serde(default)]
    internal: bool,
    hash: Option<String>,
    #[serde(rename = "legacyHash")]
    legacy_hash: Option<String>,
    error: Option<String>,
}
#[derive(Deserialize)]
struct CodexDocumentMetadata {
    #[serde(default)]
    #[serde(rename = "allowImplicitInvocation")]
    allow_implicit_invocation: Option<bool>,
    #[serde(flatten)]
    document: DocumentMetadata,
    #[serde(default)]
    interface: serde_json::Value,
}
impl Engine {
    fn codex_documents(
        &self,
        paths: &[String],
    ) -> Result<BTreeMap<String, CodexDocumentMetadata>, String> {
        if paths.is_empty() {
            return Ok(BTreeMap::new());
        }
        let documents: Vec<CodexDocumentMetadata> =
            worker::call(self, "documents", serde_json::json!([paths, true]), None)?;
        Ok(documents
            .into_iter()
            .map(|d| (d.document.path.clone(), d))
            .collect())
    }
    fn documents(&self, paths: &[String]) -> Result<BTreeMap<String, DocumentMetadata>, String> {
        self.document_metadata(paths, false)
    }
    fn document_metadata(
        &self,
        paths: &[String],
        memoize: bool,
    ) -> Result<BTreeMap<String, DocumentMetadata>, String> {
        if paths.is_empty() {
            return Ok(BTreeMap::new());
        }
        let documents: Vec<DocumentMetadata> = worker::call(
            self,
            "documents",
            serde_json::json!([paths, false, memoize]),
            None,
        )
        .map_err(|error| format!("Cannot inspect skill documents: {error}"))?;
        Ok(documents
            .into_iter()
            .map(|document| (document.path.clone(), document))
            .collect())
    }
    fn lock_path(&self, target: &Target) -> Result<PathBuf, String> {
        let path = if target.scope == "global" {
            let state = self.env_home("XDG_STATE_HOME", ".agents");
            state.join(
                if !self.isolated
                    && std::env::var("XDG_STATE_HOME").is_ok_and(|v| !v.trim().is_empty())
                {
                    "skills/.skill-lock.json"
                } else {
                    ".skill-lock.json"
                },
            )
        } else {
            target.directory(&self.home)?.join("skills-lock.json")
        };
        Ok(path)
    }
    fn lock(&self, target: &Target) -> Result<serde_json::Value, String> {
        let path = self.lock_path(target)?;
        if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
            return Err("Expected a regular skills lock file.".into());
        }
        match fs::read(path) {
            Ok(bytes) => {
                let mut value: serde_json::Value = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("Cannot inspect lockfile: {e}"))?;
                let version = value["version"]
                    .as_u64()
                    .ok_or("Invalid skills lock version.")?;
                let global = target.scope == "global";
                if !matches!(version, 1 | 2) && !(global && version == 3) {
                    return Err("Unsupported upstream lock schema version. Update checking was not started.".into());
                }
                let entries = value["skills"]
                    .as_object_mut()
                    .ok_or("Invalid skills lock.")?;
                for record in entries.values_mut() {
                    let fields = record.as_object_mut().ok_or("Invalid skill record.")?;
                    // Upstream migrates global records in memory, and writes on mutation only.
                    if global && version < 3 {
                        fields.remove("contentHash");
                        if !fields.get("skillFolderHash").is_some_and(|v| v.is_string()) {
                            fields.insert("skillFolderHash".into(), "".into());
                        }
                    }
                }
                if global {
                    value["version"] = 3.into();
                }
                Ok(value)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok(serde_json::json!({"skills":{}}))
            }
            Err(e) => Err(e.to_string()),
        }
    }
}

fn preserved_lock_entry(
    engine: &Engine,
    target: &Target,
    before: &serde_json::Value,
    after: &serde_json::Value,
    name: &str,
) -> bool {
    let old = &before["skills"][name];
    let new = &after["skills"][name];
    if old == new {
        return true;
    }
    if target.scope != "project" || before["version"] != 1 || after["version"] != 2 {
        return false;
    }
    let (Some(old_fields), Some(new_fields)) = (old.as_object(), new.as_object()) else {
        return false;
    };
    if !old_fields
        .iter()
        .filter(|(key, _)| *key != "computedHash")
        .eq(new_fields.iter().filter(|(key, _)| *key != "computedHash"))
    {
        return false;
    }
    let folder = restoration::folder_name(name);
    if folder.is_empty() {
        return false;
    }
    let Ok(project) = target.directory(&engine.home) else {
        return false;
    };
    let path = project.join(".agents/skills").join(folder);
    let migrated = if path.join("SKILL.md").is_file() {
        let path = path.to_string_lossy().into_owned();
        engine
            .documents(std::slice::from_ref(&path))
            .ok()
            .and_then(|mut documents| documents.remove(&path))
            .filter(|doc| {
                doc.legacy_hash.is_some()
                    && doc.legacy_hash.as_deref() == old["computedHash"].as_str()
            })
            .and_then(|doc| doc.hash)
    } else {
        None
    };
    new["computedHash"].as_str() == Some(migrated.as_deref().unwrap_or(""))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceSkill {
    #[serde(skip)]
    use_signature: Option<Vec<u8>>,
    #[serde(skip)]
    download_source: Option<String>,
    #[serde(skip)]
    download_digest: Option<String>,
    download_url: Option<String>,
    file_count: Option<usize>,
    plugin_name: Option<String>,
    selection_fingerprint: Option<String>,
    internal: bool,
    name: String,
    description: String,
    path: String,
    content: String,
    #[serde(skip)]
    signature: Option<Vec<u8>>,
    fingerprint: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    provider: bool,
    source: String,
    skill_filter: Option<String>,
    skills: Vec<SourceSkill>,
    warnings: Vec<String>,
}
struct TemporaryDirectory(PathBuf);
impl TemporaryDirectory {
    fn new() -> Result<Self, String> {
        // Clock readings can repeat between parallel update inspections on macOS.
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "skills-space-read-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        let path = dunce::canonicalize(path).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}
impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsedSource {
    owner_repo: Option<String>,
    #[serde(rename = "type")]
    source_type: String,
    url: String,
    local_path: Option<String>,
    #[serde(rename = "ref")]
    reference: Option<String>,
    subpath: Option<String>,
    skill_filter: Option<String>,
}
fn parsed_source(engine: &Engine, source: &str) -> Result<ParsedSource, String> {
    if source.is_empty()
        || source.len() > 8192
        || source.starts_with('-')
        || source.chars().any(char::is_control)
    {
        return Err("Enter a valid skill source.".into());
    }
    // Upstream may normalize a GitHub URL and discard its original userinfo/query.
    // Reject secrets on the supplied URL before inspecting the normalized repository.
    let mut supplied = source;
    while let Some(next) = supplied
        .strip_prefix("github:")
        .or_else(|| supplied.strip_prefix("gitlab:"))
    {
        supplied = next;
    }
    if reqwest::Url::parse(supplied).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && (!url.username().is_empty() || url.password().is_some() || url.query().is_some())
    }) {
        return Err("Credential-bearing or query URLs cannot be previewed. Use your Git credential configuration.".into());
    }
    let output = run_process(
        engine
            .command(&engine.node, &engine.home)
            .arg(engine.resources.join("inspect-upstream-source.mjs"))
            .arg(source),
    )?;
    if !output.success {
        return Err("Could not parse this source reliably. Review its syntax.".into());
    }
    let parsed: ParsedSource =
        serde_json::from_str(&output.stdout).map_err(|_| "Unsupported source parser response.")?;
    if parsed
        .skill_filter
        .as_ref()
        .is_some_and(|s| !explicit_skill_name(s))
    {
        return Err(
            "Choose an explicit skill filter; wildcards are unavailable in source preview.".into(),
        );
    }
    if parsed
        .reference
        .as_ref()
        .is_some_and(|r| r.is_empty() || r.starts_with('-') || r.chars().any(char::is_control))
    {
        return Err("Invalid Git reference.".into());
    }
    Ok(parsed)
}
fn parsed_git_location(parsed: &ParsedSource) -> Result<GitSource, String> {
    if !matches!(parsed.source_type.as_str(), "github" | "gitlab" | "git") {
        return Err(
            "This source cannot be reliably previewed. Use its original installation instructions."
                .into(),
        );
    }
    if parsed.url.contains('#') {
        return Err("This fragment form cannot be reliably previewed.".into());
    }
    validate_git_url(&parsed.url)?;
    Ok(GitSource {
        url: parsed.url.clone(),
        reference: parsed.reference.clone(),
    })
}
#[derive(Clone)]
struct GitSource {
    url: String,
    reference: Option<String>,
}
// This is only a URL/protocol safety boundary. Source semantics belong to upstream.
fn validate_git_url(input: &str) -> Result<(), String> {
    if input.chars().any(char::is_control) || input.starts_with('-') {
        return Err("Invalid repository URL.".into());
    }
    if input.starts_with("git@") && input.contains(':') {
        return Ok(());
    }
    let url = reqwest::Url::parse(input).map_err(|_| "Unsupported repository URL.")?;
    if (!url.username().is_empty() && url.scheme() != "ssh")
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Credential-bearing or query URLs cannot be previewed. Use your Git credential configuration.".into());
    }
    if !matches!(url.scheme(), "https" | "http" | "ssh" | "git" | "file") {
        return Err("Unsupported repository protocol.".into());
    }
    if matches!(url.host_str(), Some("github.com" | "gitlab.com"))
        || url.path().ends_with(".git")
        || matches!(url.scheme(), "ssh" | "git" | "file")
    {
        return Ok(());
    }
    Err(
        "This source cannot be reliably previewed. Use its original installation instructions."
            .into(),
    )
}
fn prepare_skill_tree(engine: &Engine, root: &Path, revision: &str) -> Result<(), String> {
    engine.report_installation("fetching", 0, 0);
    let result = run_git_transfer(
        engine
            .command(&engine.node, &engine.home)
            .arg(engine.resources.join("prepare-skill-tree.mjs"))
            .arg(root)
            .arg(revision),
        None,
    )?;
    if !result.success {
        return Err(format!(
            "Cannot prepare Git skill directories: {}",
            result.stderr
        ));
    }
    Ok(())
}
fn clone_repository(engine: &Engine, location: &GitSource) -> Result<TemporaryDirectory, String> {
    let temp = clone_index(engine, location)?;
    prepare_skill_tree(engine, &temp.0.join("repo"), update_git::revision(location))?;
    Ok(temp)
}
fn clone_index(engine: &Engine, location: &GitSource) -> Result<TemporaryDirectory, String> {
    engine.report_installation("cloning", 0, 0);
    let temp = TemporaryDirectory::new()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp.0, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let mut command = engine.command(Path::new("git"), &engine.home);
    command.args([
        "-c",
        "core.hooksPath=/dev/null",
        "clone",
        "--depth",
        "1",
        "--filter=blob:none",
        "--no-checkout",
    ]);
    if engine.progress.is_some() {
        command.arg("--progress");
    }
    let pinned = location.reference.as_deref().filter(|s| is_commit(s));
    if let Some(reference) = location.reference.as_deref().filter(|_| pinned.is_none()) {
        command.arg("--branch").arg(reference);
    }
    command
        .arg("--")
        .arg(&location.url)
        .arg(temp.0.join("repo"));
    let output = run_git_transfer(&mut command, engine.progress.clone())?;
    if !output.success {
        return Err(format!("Cannot inspect repository: {}", output.stderr));
    }
    let repo = temp.0.join("repo");
    if let Some(commit) = pinned {
        inspection_session::git(
            engine,
            &repo,
            &[
                "fetch",
                "--depth",
                "1",
                "--no-tags",
                "--filter=blob:none",
                "--",
                "origin",
                commit,
            ],
        )?;
        if !inspection_session::git(engine, &repo, &["rev-parse", "FETCH_HEAD"])?
            .trim()
            .eq_ignore_ascii_case(commit)
        {
            return Err("Could not verify the requested Git commit.".into());
        }
    }
    Ok(temp)
}
fn contained_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if path.is_absolute()
        || path
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return Err("Invalid source subdirectory.".into());
    }
    let canonical = dunce::canonicalize(root.join(path)).map_err(|e| e.to_string())?;
    if !canonical.starts_with(dunce::canonicalize(root).map_err(|e| e.to_string())?) {
        return Err("Source path escapes the repository.".into());
    }
    Ok(canonical)
}
// Bounded, read-only byte comparison. Unknown trees never count as verified installs.
fn tree_signature(root: &Path) -> Option<Vec<u8>> {
    bounded_signature(root, false)
}
// Upstream copyDirectory omits metadata.json and Python cache directories at every depth.
// Filter only the source expectation; actual installed/unrelated content remains fully observed.
fn source_install_signature(root: &Path) -> Option<Vec<u8>> {
    bounded_signature(root, true)
}
// Relative paths in source metadata and signatures use a portable separator.
fn relative_path_text(path: &Path) -> String {
    path.components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}
fn bounded_signature(root: &Path, source: bool) -> Option<Vec<u8>> {
    signature_profile(root, if source { 1 } else { 0 })
}
const MAX_SKILL_CONTENT_BYTES: usize = 16 * 1024 * 1024;
fn visit_signature(
    root: &Path,
    profile: u8,
    ignore_cache: bool,
    mut sink: impl FnMut(&[u8]),
) -> Option<()> {
    fn visit(
        root: &Path,
        path: &Path,
        sink: &mut impl FnMut(&[u8]),
        size: &mut usize,
        count: &mut usize,
        profile: u8,
        ignore_cache: bool,
    ) -> Option<()> {
        let mut entries = fs::read_dir(path)
            .ok()?
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let kind = entry.file_type().ok()?;
            if ignore_cache
                && (kind.is_dir() || kind.is_file())
                && entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| update_safety::ignored(name, kind.is_dir()))
            {
                continue;
            }
            // Consolidation moves the whole folder. Never compare a filtered subset.
            if profile == 3
                && (entry.file_name() == ".git"
                    || entry.file_name() == "node_modules"
                    || entry.file_name().to_str().is_none()
                    || !(kind.is_dir() || kind.is_file()))
            {
                return None;
            }
            if (profile < 2 || profile == 2 && kind.is_dir()) && entry.file_name() == ".git"
                || profile < 2 && entry.file_name() == "node_modules"
            {
                continue;
            }
            *count += 1;
            if *count > 2000 {
                return None;
            }
            if matches!(profile, 1 | 2)
                && (entry.file_name() == "metadata.json"
                    || kind.is_dir()
                        && matches!(
                            entry.file_name().to_str(),
                            Some("__pycache__" | "__pypackages__")
                        ))
            {
                continue;
            }
            if kind.is_symlink() {
                return None;
            }
            if kind.is_dir() {
                visit(
                    root,
                    &entry.path(),
                    sink,
                    size,
                    count,
                    profile,
                    ignore_cache,
                )?;
            } else if kind.is_file() {
                let length = usize::try_from(entry.metadata().ok()?.len()).ok()?;
                let name = relative_path_text(entry.path().strip_prefix(root).ok()?);
                if length > MAX_SKILL_CONTENT_BYTES
                    || *size + length + name.len() > MAX_SKILL_CONTENT_BYTES
                {
                    return None;
                }
                sink(&(name.len() as u64).to_le_bytes());
                sink(name.as_bytes());
                sink(&(length as u64).to_le_bytes());
                let mut file = fs::File::open(entry.path()).ok()?;
                let mut buffer = [0u8; 8192];
                let mut remaining = length;
                while remaining > 0 {
                    let count = remaining.min(buffer.len());
                    file.read_exact(&mut buffer[..count]).ok()?;
                    sink(&buffer[..count]);
                    remaining -= count;
                }
                if file.read(&mut buffer[..1]).ok()? != 0 {
                    return None;
                }
                *size += 16 + length + name.len();
            } else {
                return None;
            }
        }
        Some(())
    }
    visit(root, root, &mut sink, &mut 0, &mut 0, profile, ignore_cache)
}
fn signature_profile(root: &Path, profile: u8) -> Option<Vec<u8>> {
    let mut result = Vec::new();
    visit_signature(root, profile, false, |bytes| {
        result.extend_from_slice(bytes)
    })?;
    Some(result)
}
type TreeDigest = [u8; 32];
fn digest_hex(digest: TreeDigest) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}
fn tree_digest(root: &Path) -> Option<TreeDigest> {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    visit_signature(root, 0, false, |bytes| digest.update(bytes))?;
    Some(digest.finalize().into())
}
fn inspect(engine: &Engine, source: &str) -> Result<Inspection, String> {
    inspect_with_options(engine, source, false)
}
fn inspect_with_options(
    engine: &Engine,
    source: &str,
    include_internal: bool,
) -> Result<Inspection, String> {
    inspect_for_install(engine, source, include_internal, None)
}
fn inspect_for_install(
    engine: &Engine,
    source: &str,
    include_internal: bool,
    alias: Option<(&str, &str)>,
) -> Result<Inspection, String> {
    let source = source.trim();
    if source.is_empty() || source.starts_with('-') {
        return Err("Enter a skill source.".into());
    }
    let parsed = parsed_source(engine, source)?;
    if matches!(parsed.source_type.as_str(), "download" | "well-known") {
        let mut inspection = if parsed.source_type == "download" {
            downloads::inspect_with_alias(engine, source, &parsed.url, include_internal, alias)?
        } else {
            provider::inspect_with_alias(engine, source, &parsed.url, include_internal, alias)?
        };
        // Provider snapshots use installed names. Review still selects the source name.
        if let Some((original, installed)) = alias {
            inspection.skills.retain(|skill| skill.name == installed);
            for skill in &mut inspection.skills {
                skill.name = original.into();
            }
        }
        if let Some(filter) = parsed.skill_filter {
            inspection
                .skills
                .retain(|s| s.name.eq_ignore_ascii_case(&filter));
            if inspection.skills.len() != 1 {
                return Err("Website skill selector did not match one skill.".into());
            }
            inspection.skill_filter = Some(filter);
        }
        return Ok(inspection);
    }
    let local = Path::new(parsed.local_path.as_deref().unwrap_or(source));
    let temp;
    let base = if parsed.source_type == "local" {
        if !Path::new(source).is_absolute() || !local.is_dir() {
            return Err("Choose an existing absolute local directory; the interface expands ~ before preview.".into());
        }
        dunce::canonicalize(local).map_err(|e| e.to_string())?
    } else {
        let location = parsed_git_location(&parsed)?;
        temp = clone_repository(engine, &location)?;
        temp.0.join("repo")
    };
    let path = if let Some(subpath) = &parsed.subpath {
        contained_path(&base, subpath)?
    } else {
        base.clone()
    };
    inspect_directory(
        engine,
        source,
        include_internal,
        parsed,
        &base,
        &path,
        alias,
    )
}
fn inspect_directory(
    engine: &Engine,
    source: &str,
    include_internal: bool,
    parsed: ParsedSource,
    base: &Path,
    path: &Path,
    alias: Option<(&str, &str)>,
) -> Result<Inspection, String> {
    engine.report_installation("checking", 0, 0);
    let path = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    let mut skills = Vec::new();
    let mut warnings = Vec::new();
    let groups = plugins::discover(engine, &path)?;
    let selected = plugins::selected_paths(
        engine,
        base,
        &path,
        include_internal,
        parsed.skill_filter.as_deref(),
    )?;
    let paths = selected.paths;
    warnings.extend(selected.warnings);
    let mut names = std::collections::BTreeSet::new();
    for (document_path, document) in engine.documents(&paths)? {
        let (Some(name), Some(description)) = (document.name, document.description) else {
            warnings.push(format!(
                "{document_path}: {}",
                document.error.unwrap_or_default()
            ));
            continue;
        };
        if !names.insert(name.to_lowercase()) {
            return Err("Duplicate skill names: preview cannot reliably select a unique skill. Use upstream CLI.".into());
        }
        if document.internal && !include_internal {
            continue;
        }
        let content = fs::read_to_string(Path::new(&document_path).join("SKILL.md"))
            .map_err(|e| e.to_string())?;
        skills.push(SourceSkill {
            use_signature: signature_profile(Path::new(&document_path), 2),
            download_source: None,
            download_digest: None,
            download_url: None,
            file_count: None,
            selection_fingerprint: plugins::selection_fingerprint(
                &document.hash,
                &groups.get(&document_path).cloned(),
            ),
            plugin_name: groups.get(&document_path).cloned(),
            internal: document.internal,
            name,
            description,
            content,
            path: document_path.clone(),
            signature: source_install_signature(Path::new(&document_path)),
            fingerprint: document.hash,
        });
    }
    if parsed.skill_filter.is_some() {
        if skills.len() != 1 {
            return Err("The source skill filter does not identify one visible skill. Review the name or explicitly show internal skills; no installation was started.".into());
        }
    }
    if skills.is_empty() {
        return Err(format!(
            "No reliably previewable skills. {}",
            warnings.join("\n")
        ));
    }
    for skill in &mut skills {
        if let Some((_, installed)) = alias.filter(|(original, _)| skill.name == *original) {
            // Keep the original selection fingerprint independent of the rewritten SKILL.md.
            let (signature, hash) = renamed_document(
                engine,
                Path::new(&skill.path),
                installed,
                skill.signature.as_deref(),
            )?;
            skill.signature = Some(signature);
            skill.fingerprint = Some(hash);
        }
        skill.path = relative_path_text(
            Path::new(&skill.path)
                .strip_prefix(&path)
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(Inspection {
        session_id: None,
        provider: false,
        source: source.into(),
        skill_filter: parsed.skill_filter,
        skills,
        warnings,
    })
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Operation {
    #[serde(default)]
    dsh_context_key: Option<String>,
    #[serde(default)]
    inspection_session: Option<String>,
    #[serde(default)]
    sync_origin: Option<skill_sync::Origin>,
    target: Target,
    action: String,
    source: Option<String>,
    skills: Vec<String>,
    agents: Vec<String>,
    copy: bool,
    #[serde(default)]
    source_hashes: Option<BTreeMap<String, Option<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    update_selection: Option<BTreeMap<String, update_scope::Selection>>,
    #[serde(default)]
    include_internal: bool,
    #[serde(default)]
    removals: Option<Vec<RemovalPlan>>,
    #[serde(default)]
    eve_subagents: Vec<String>,
    #[serde(default)]
    removal_source: Option<String>,
}
// Match the pinned CLI's isSkillGlob. Bulk selectors bypass reviewed names.
fn explicit_skill_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains(['*', '?', '[', ']', '{', '}'])
        && !["!(", "+(", "@("]
            .iter()
            .any(|pattern| name.contains(pattern))
        && !name.chars().any(char::is_control)
}

fn validate_install_name(operation: &Operation) -> Result<(), String> {
    let Some(name) = &operation.rename else {
        return Ok(());
    };
    if operation.action != "add"
        || operation.sync_origin.is_some()
        || operation.skills.len() != 1
        || operation.skills[0] == *name
        || !restoration::safe_name(name)
        || restoration::folder_name(name) != *name
    {
        return Err("Choose a valid installation name for one source skill.".into());
    }
    if operation.agents.iter().any(|id| id == dsh::ID)
        && (name.len() > 64 || name.contains(['.', '_']))
    {
        return Err("Invalid DSH installation name.".into());
    }
    Ok(())
}

fn operation_args(engine: &Engine, operation: &Operation) -> Result<Vec<String>, String> {
    operation_args_with_agents(engine, operation, None)
}
fn operation_args_with_agents(
    engine: &Engine,
    operation: &Operation,
    agents: Option<&[Agent]>,
) -> Result<Vec<String>, String> {
    operation.target.directory(&engine.home)?;
    validate_install_name(operation)?;
    if operation.skills.is_empty()
        || operation
            .skills
            .iter()
            .any(|name| !explicit_skill_name(name))
    {
        return Err("Choose explicit skill names.".into());
    }
    if !matches!(operation.action.as_str(), "add" | "remove" | "update") {
        return Err("Unsupported operation.".into());
    }
    if operation.include_internal && operation.action != "add" {
        return Err("Internal source selection is only valid for installation.".into());
    }
    eve::validate_operation(engine, operation)?;
    dsh::validate_target(engine, operation)?;
    let owned;
    let catalog = match agents {
        Some(agents) => agents,
        None => {
            owned = engine.agents(&operation.target)?;
            &owned
        }
    };
    if operation.action == "update" && !operation.agents.is_empty() {
        return Err("Upstream does not support single-Agent updates.".into());
    }
    if operation.action != "update"
        && (operation.agents.is_empty()
            || operation
                .agents
                .iter()
                .any(|id| id == "iflow-cli" || !catalog.iter().any(|agent| &agent.id == id)))
    {
        return Err("Choose supported Agent targets.".into());
    }
    let mut args = vec![operation.action.clone()];
    if operation.action == "add" {
        args.push(
            operation
                .source
                .clone()
                .filter(|source| !source.is_empty() && !source.starts_with('-'))
                .ok_or("Missing source.")?,
        );
    }
    if operation.action == "update" {
        args.extend(operation.skills.clone());
    } else {
        if operation.action == "add" {
            args.push("--skill".into());
        }
        args.extend(operation.skills.clone());
        if let Some(name) = &operation.rename {
            args.extend(["--rename".into(), name.clone()]);
        }
        args.push("--agent".into());
        args.extend(operation.agents.clone());
    }
    if operation.target.scope == "global" {
        args.push("--global".into());
    } else if operation.action == "update" {
        args.push("--project".into());
    }
    if operation.action == "add" {
        if engine.full_depth {
            args.push("--full-depth".into());
        }
        if operation.agents.iter().any(|id| id == "eve") {
            args.push("--subagent".into());
            args.extend(if operation.eve_subagents.is_empty() {
                vec!["root".into()]
            } else {
                operation.eve_subagents.clone()
            });
        }
        if operation.copy {
            args.push("--copy".into());
        }
    }
    args.push("--yes".into());
    Ok(args)
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemovalPath {
    path: String,
    kind: String,
    agents: Vec<String>,
    selected: bool,
    link_target: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemovalPlan {
    skill: String,
    agents: Vec<String>,
    paths: Vec<RemovalPath>,
    shared: bool,
    cleanup_possible: bool,
    lock_present: bool,
    lock_record: serde_json::Value,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalObservation {
    path: String,
    kind: String,
    agents: Vec<String>,
    selected: bool,
    outcome: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalReport {
    kept_by_agents: Vec<String>,
    paths: Vec<RemovalObservation>,
    lock: String,
    unrelated_preserved: bool,
}
// The pinned CLI protects real project copies in ordinary repository
// directories. Reject a reviewed removal it would skip before it can remove
// another placement or drop the shared lock record.
fn check_project_removal_copies(
    engine: &Engine,
    project: &Path,
    lock: &serde_json::Value,
    name: &str,
    paths: &BTreeMap<String, RemovalPath>,
) -> Result<(), String> {
    let ordinary_copies = paths
        .values()
        .filter(|path| {
            path.selected
                && path.kind == "copy"
                && Path::new(&path.path)
                    .strip_prefix(project)
                    .ok()
                    .and_then(|relative| relative.components().next())
                    .is_some_and(|part| !part.as_os_str().to_string_lossy().starts_with('.'))
        })
        .map(|path| path.path.clone())
        .collect::<Vec<_>>();
    if ordinary_copies.is_empty() {
        return Ok(());
    }
    let entry = &lock["skills"][name];
    let canonical = project
        .join(".agents/skills")
        .join(restoration::folder_name(name))
        .to_string_lossy()
        .into_owned();
    let mut inspect = ordinary_copies.clone();
    inspect.push(canonical.clone());
    let documents = engine.documents(&inspect)?;
    let expected = if lock["version"] == 1 {
        documents
            .get(&canonical)
            .filter(|doc| {
                doc.legacy_hash.is_some()
                    && doc.legacy_hash.as_deref() == entry["computedHash"].as_str()
            })
            .and_then(|doc| doc.hash.as_deref())
    } else {
        entry["computedHash"]
            .as_str()
            .filter(|hash| !hash.is_empty())
    };
    let source = (entry["sourceType"] == "local")
        .then(|| entry["source"].as_str())
        .flatten()
        .map(|source| project.join(source));
    for path in ordinary_copies {
        let copy = Path::new(&path);
        if source
            .as_ref()
            .is_some_and(|source| copy.starts_with(source) || source.starts_with(copy))
            || expected.is_none()
            || documents.get(&path).and_then(|doc| doc.hash.as_deref()) != expected
        {
            return Err(format!("The current skills CLI keeps this project folder because it cannot verify it as an unmodified installation: {path}. Review the folder before removing it manually."));
        }
    }
    Ok(())
}

fn removal_plan(
    engine: &Engine,
    operation: &Operation,
    inventory: &Inventory,
) -> Result<Vec<RemovalPlan>, String> {
    removal_plan_with_lock(
        engine,
        operation,
        inventory,
        &engine.lock(&operation.target)?,
    )
}
fn removal_plan_with_lock(
    engine: &Engine,
    operation: &Operation,
    inventory: &Inventory,
    lock: &serde_json::Value,
) -> Result<Vec<RemovalPlan>, String> {
    if operation.agents.iter().any(|id| id == "codex")
        && inventory
            .skills
            .iter()
            .filter(|skill| operation.removal_source.is_none() || skill.cli_managed)
            .any(|skill| {
                operation.skills.contains(&skill.name)
                    && skill
                        .codex_state
                        .as_ref()
                        .is_some_and(|state| state.lifecycle_owner != "skills-cli")
            })
    {
        return Err(
            "Native Codex skills must be managed through their owning plugin or source directory."
                .into(),
        );
    }
    if let Some(plan) = skill_sync::removal_plan(engine, operation)? {
        return Ok(plan);
    }
    let canonical_base = operation
        .target
        .directory(&engine.home)?
        .join(".agents/skills");
    let canonical_base = dunce::canonicalize(&canonical_base).unwrap_or(canonical_base);
    let mut plans = Vec::new();
    for name in &operation.skills {
        let records: Vec<_> = inventory
            .skills
            .iter()
            .filter(|skill| &skill.name == name)
            // A lock source owns CLI installs, not same-name native Pi/package skills.
            .filter(|skill| operation.removal_source.is_none() || skill.cli_managed)
            .collect();
        if operation.agents.iter().any(|id| id == "fx")
            && records.iter().any(|record| {
                record.agents.iter().any(|id| id == "fx")
                    && !record.cli_agents.iter().any(|id| id == "fx")
            })
        {
            return Err("This fx skill belongs to its previous installation directory. Open its directory to manage it.".into());
        }
        if records.iter().any(|record| {
            record.agents.iter().any(|id| id == dsh::ID)
                && operation.agents.iter().any(|id| id == dsh::ID)
                && !record.cli_agents.iter().any(|id| id == dsh::ID)
        }) {
            return Err("This DSH skill is outside the original CLI target. Manage its source directory directly.".into());
        }
        if records.iter().any(|record| {
            record
                .pi_state
                .as_ref()
                .is_some_and(|state| !state.cli_addressable)
                && operation.agents.iter().any(|id| id == "pi")
                && !record
                    .cli_agents
                    .iter()
                    .any(|id| id != "pi" && operation.agents.contains(id))
        }) {
            return Err("This Pi skill is outside the upstream CLI installation paths. Manage its source directory or package directly.".into());
        }
        if records.iter().any(|record| {
            record.hermes_origin.is_some()
                && operation
                    .agents
                    .iter()
                    .any(|id| record.agents.contains(id) && !record.cli_agents.contains(id))
                && !record
                    .cli_agents
                    .iter()
                    .any(|id| operation.agents.contains(id))
        }) {
            return Err("These Hermes skills are outside the upstream CLI installation paths. Manage them in Hermes or open their directories.".into());
        }
        let mut paths = BTreeMap::<String, RemovalPath>::new();
        for record in &records {
            for agent in inventory
                .agents
                .iter()
                .filter(|agent| record.agents.contains(&agent.id))
            {
                for directory in std::iter::once(&agent.path).chain(&agent.additional_paths) {
                    let entries = match fs::read_dir(directory) {
                        Ok(entries) => entries,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                        Err(error) => {
                            return Err(format!("Cannot inspect removal targets: {error}"))
                        }
                    };
                    for entry in entries {
                        let path = entry.map_err(|error| error.to_string())?.path();
                        if !dunce::canonicalize(&path)
                            .is_ok_and(|actual| actual.to_string_lossy() == record.path)
                        {
                            continue;
                        }
                        let metadata =
                            fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
                        let shared = !metadata.is_symlink()
                            && path
                                .parent()
                                .and_then(|parent| dunce::canonicalize(parent).ok())
                                .as_ref()
                                == Some(&canonical_base);
                        // A configured Hermes root can be a /private alias of the same shared directory.
                        // Merge that physical shared entry, retaining separate Agent symlinks.
                        let key = if shared {
                            paths
                                .values()
                                .find(|item| {
                                    item.kind == "shared"
                                        && fs::canonicalize(&item.path).ok()
                                            == fs::canonicalize(&path).ok()
                                })
                                .map(|item| item.path.clone())
                                .unwrap_or_else(|| path.to_string_lossy().into_owned())
                        } else {
                            path.to_string_lossy().into_owned()
                        };
                        let item = paths.entry(key.clone()).or_insert_with(|| RemovalPath {
                            path: key,
                            kind: if shared {
                                "shared"
                            } else if metadata.is_symlink() {
                                "link"
                            } else {
                                "copy"
                            }
                            .into(),
                            agents: Vec::new(),
                            selected: false,
                            link_target: fs::read_link(&path)
                                .ok()
                                .map(|path| path.to_string_lossy().into_owned()),
                        });
                        if !item.agents.contains(&agent.id) {
                            item.agents.push(agent.id.clone());
                        }
                    }
                }
            }
        }
        let shared = paths.values().any(|path| {
            path.kind == "shared" && path.agents.iter().any(|id| operation.agents.contains(id))
        });
        let mut agents = operation.agents.clone();
        if shared {
            // Universal Agents share actual content. Include links to that same content,
            // but never widen another skill's targets or include independent copies.
            for record in &records {
                if Path::new(&record.path).parent() == Some(canonical_base.as_path()) {
                    agents.extend(record.cli_agents.iter().cloned());
                }
            }
        }
        agents.sort();
        agents.dedup();
        if agents.iter().any(|id| id == "eve") {
            let mut expanded = operation.clone();
            expanded.agents = agents.clone();
            eve::validate_operation(engine, &expanded)?;
            eve::add_removal_paths(engine, &operation.target, name, &mut paths)?;
        }
        for path in paths.values_mut() {
            path.agents.sort();
            // Old Agent directories remain visible, but remove only targets current
            // install roots and Eve's explicitly reviewed subagent slots.
            path.selected = path.agents.iter().any(|id| {
                agents.contains(id)
                    && (id == "eve"
                        || inventory.agents.iter().any(|agent| {
                            &agent.id == id
                                && Path::new(&path.path).parent() == Some(Path::new(&agent.path))
                        }))
            });
            if shared
                && !path.selected
                && path.kind == "link"
                && dunce::canonicalize(&path.path)
                    .is_ok_and(|dest| dest.parent() == Some(canonical_base.as_path()))
            {
                return Err("An unselected link still points to this shared skill. Review its directory before removal.".into());
            }
        }
        if operation.target.scope == "project" {
            check_project_removal_copies(
                engine,
                &operation.target.directory(&engine.home)?,
                &lock,
                name,
                &paths,
            )?;
        }
        let cleanup_possible = paths
            .values()
            .any(|path| path.kind == "shared" && !path.selected)
            && !inventory.agents.iter().any(|agent| {
                agent.detected
                    && !agents.contains(&agent.id)
                    && fs::symlink_metadata(Path::new(&agent.path).join(name)).is_ok()
            });
        plans.push(RemovalPlan {
            skill: name.clone(),
            agents,
            paths: paths.into_values().collect(),
            shared,
            cleanup_possible,
            lock_present: !lock["skills"][name].is_null(),
            lock_record: lock["skills"][name].clone(),
        });
    }
    Ok(plans)
}
fn removal_report(
    observed_lock: &Result<serde_json::Value, String>,
    plan: &RemovalPlan,
    unrelated_preserved: bool,
) -> RemovalReport {
    let paths = plan
        .paths
        .iter()
        .map(|path| {
            let outcome = match fs::symlink_metadata(&path.path) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => "removed",
                Err(_) => "unknown",
                Ok(metadata) if metadata.is_symlink() && !Path::new(&path.path).exists() => {
                    "broken"
                }
                Ok(metadata)
                    if metadata.is_symlink() != (path.kind == "link")
                        || (metadata.is_symlink()
                            && fs::read_link(&path.path)
                                .ok()
                                .map(|p| p.to_string_lossy().into_owned())
                                != path.link_target) =>
                {
                    "changed"
                }
                Ok(_) => "retained",
            };
            RemovalObservation {
                path: path.path.clone(),
                kind: path.kind.clone(),
                agents: path.agents.clone(),
                selected: path.selected,
                outcome: outcome.into(),
            }
        })
        .collect();
    let lock = match observed_lock {
        Ok(lock) if lock["skills"][&plan.skill].is_null() => {
            if plan.lock_present {
                "removed"
            } else {
                "absent"
            }
        }
        Ok(lock) if lock["skills"][&plan.skill] == plan.lock_record => "retained",
        Ok(_) => "changed",
        Err(_) => "unknown",
    };
    RemovalReport {
        kept_by_agents: Vec::new(),
        paths,
        lock: lock.into(),
        unrelated_preserved,
    }
}

#[derive(Serialize)]
pub struct ItemResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    destination: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    agents: Vec<String>,
    skill: String,
    status: String,
    message: String,
    removal: Option<RemovalReport>,
    eve_paths: Option<Vec<eve::EveObservation>>,
}
#[derive(Serialize)]
pub struct OperationResult {
    items: Vec<ItemResult>,
    inventory: Option<Inventory>,
    logs: String,
}
struct MutationBatch {
    skills: Vec<String>,
    before: Inventory,
    lock: serde_json::Value,
    signatures: BTreeMap<(String, String), Option<TreeDigest>>,
    after_signatures: BTreeMap<(String, String), Option<TreeDigest>>,
    after_lock: Result<serde_json::Value, String>,
    output: Result<ProcessResult, String>,
    observed: Result<Inventory, String>,
    structured: bool,
}
fn lifecycle_inventory(mut inventory: Inventory, action: &str) -> Inventory {
    if action == "update" {
        inventory
            .skills
            .retain(|skill| skill.source_type.as_deref() != Some("local-sync"));
    }
    inventory
}
fn inventory_digests(inventory: &Inventory) -> BTreeMap<(String, String), Option<TreeDigest>> {
    inventory
        .skills
        .iter()
        .map(|skill| {
            (
                (skill.name.clone(), skill.path.clone()),
                tree_digest(Path::new(&skill.path)),
            )
        })
        .collect()
}

fn apply(engine: &Engine, operation: &Operation) -> Result<OperationResult, String> {
    let _lock = MUTATION
        .try_lock()
        .map_err(|_| "Another change is running. Wait for it to finish.")?;
    if operation.action == "add" {
        engine.report_installation("checking", 0, operation.skills.len());
    }
    let mut result = apply_dispatch(engine, operation)?;
    if let Err(error) = operation
        .update_selection
        .is_none()
        .then(|| skill_sync::detach_removed_sources(engine))
        .transpose()
    {
        result.items.push(ItemResult {
            skill: operation.skills.join(", "),
            status: "failed".into(),
            message: error,
            removal: None,
            eve_paths: None,
            destination: None,
            agents: vec![],
        });
    }
    if skill_sync::has_store(engine) {
        result.inventory = engine.inventory(&operation.target).ok();
    }
    Ok(result)
}
fn apply_dispatch(engine: &Engine, operation: &Operation) -> Result<OperationResult, String> {
    if operation.sync_origin.is_some() || operation.action != "add" {
        validate_install_name(operation)?;
    }
    if operation.update_selection.is_some() {
        return apply_unlocked(engine, operation, None);
    }
    if operation.sync_origin.is_some() {
        return skill_sync::sync(engine, operation);
    }
    if operation.action == "remove"
        && operation
            .removals
            .iter()
            .flatten()
            .any(|plan| plan.paths.iter().any(|p| p.kind == "sync-link"))
    {
        return skill_sync::unlink(engine, operation);
    }
    if operation.action == "add" || !skill_sync::has_store(engine) {
        return apply_unlocked(engine, operation, None);
    }
    if operation.action == "update"
        && !operation.agents.is_empty()
        && skill_sync::selected_only(engine, operation)?
    {
        return Ok(OperationResult {
            items: skill_sync::update_selected(
                engine,
                &operation.target,
                &operation.skills,
                &operation.agents,
            )?,
            inventory: engine.inventory(&operation.target).ok(),
            logs: String::new(),
        });
    }
    let initial_sync = engine.inventory(&operation.target)?;
    let local_names: Vec<String> = operation
        .skills
        .iter()
        .filter(|name| {
            let records: Vec<_> = initial_sync
                .skills
                .iter()
                .filter(|s| &s.name == *name)
                .collect();
            !records.iter().any(|s| s.cli_managed && s.updateable)
                && records
                    .iter()
                    .any(|s| s.source_type.as_deref() == Some("local-sync"))
        })
        .cloned()
        .collect();
    if operation.action == "remove" && skill_sync::selected_only(engine, operation)? {
        return skill_sync::remove(engine, operation);
    }
    if operation.action == "update" && !local_names.is_empty() {
        let mut items = skill_sync::update(engine, &operation.target, &local_names)?;
        let mut rest = operation.clone();
        rest.skills.retain(|n| !local_names.contains(n));
        let logs = if rest.skills.is_empty() {
            String::new()
        } else {
            let next = apply_unlocked(engine, &rest, None)?;
            items.extend(next.items);
            next.logs
        };
        return Ok(OperationResult {
            items,
            inventory: engine.inventory(&operation.target).ok(),
            logs,
        });
    }
    apply_unlocked(engine, operation, Some(initial_sync))
}
// A name owns one lock entry across Agents in a scope. Only the original
// source may reuse that entry for an ordinary reinstall.
fn check_install_destination(
    engine: &Engine,
    operation: &Operation,
    inventory: &Inventory,
    lock: &serde_json::Value,
    source: &ParsedSource,
) -> Result<(), String> {
    if operation.skills.len() != 1 || operation.sync_origin.is_some() {
        return Ok(());
    }
    let original = &operation.skills[0];
    let name = operation.rename.as_ref().unwrap_or(original);
    let folder = restoration::folder_name(name);
    let entry = &lock["skills"][name];
    let occupied = "install-name-occupied";
    if !entry.is_null() {
        if operation.rename.is_some() || entry["skillName"].as_str().is_some_and(|s| s != original)
        {
            return Err(occupied.into());
        }
        if let Some(origin) = update_scope::origin(&operation.target, name, entry) {
            let same = if origin.kind == "local" && source.source_type == "local" {
                let current = source.local_path.as_deref().unwrap_or(&source.url);
                Path::new(&origin.address) == Path::new(current)
                    || dunce::canonicalize(&origin.address).is_ok_and(|path| {
                        dunce::canonicalize(current).is_ok_and(|other| other == path)
                    })
            } else {
                origin
                    .address
                    .trim_end_matches('/')
                    .trim_end_matches(".git")
                    == source.url.trim_end_matches('/').trim_end_matches(".git")
            };
            if !same {
                return Err(occupied.into());
            }
        } else if entry["sourceType"] == "download" && entry["sourceUrl"] != source.url {
            return Err(occupied.into());
        }
    }
    if lock["skills"].as_object().is_some_and(|entries| {
        entries
            .keys()
            .any(|key| key != name && restoration::folder_name(key) == folder)
    }) {
        return Err(occupied.into());
    }
    if operation.rename.is_none() {
        return Ok(());
    }
    if inventory.skills.iter().any(|skill| skill.name == *name) {
        return Err(occupied.into());
    }
    let mut paths = std::collections::BTreeSet::new();
    for agent in inventory
        .agents
        .iter()
        .filter(|agent| operation.agents.contains(&agent.id))
    {
        if agent.id == "eve" {
            paths.extend(eve::paths(operation, &engine.home, name)?);
        } else {
            paths.insert(Path::new(&agent.path).join(name));
        }
    }
    if !operation.copy && paths.len() > 1 && operation.agents.iter().any(|agent| agent != "eve") {
        paths.insert(
            operation
                .target
                .directory(&engine.home)?
                .join(".agents/skills")
                .join(name),
        );
    }
    for path in paths {
        match fs::symlink_metadata(path) {
            Ok(_) => return Err(occupied.into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn apply_unlocked(
    engine: &Engine,
    operation: &Operation,
    initial: Option<Inventory>,
) -> Result<OperationResult, String> {
    let initial_observed = match initial {
        Some(inventory) => inventory,
        None => engine.inventory(&operation.target)?,
    };
    let initial = lifecycle_inventory(initial_observed.clone(), &operation.action);
    let initial_args = operation_args_with_agents(engine, operation, Some(&initial.agents))?;
    source_removal::validate(engine, operation)?;
    let initial_lock = engine.lock(&operation.target)?;
    update_scope::validate(operation, &initial, &initial_lock)?;
    if operation.action == "update" {
        eve::validate_locked(engine, operation, &initial_lock, &initial)?;
    }
    let removals = if operation.action == "remove" {
        removal_plan_with_lock(engine, operation, &initial, &initial_lock)?
    } else {
        Vec::new()
    };
    if operation
        .removals
        .as_ref()
        .is_some_and(|confirmed| confirmed != &removals)
    {
        return Err("Removal targets changed since confirmation. Refresh and review the removal plan again.".into());
    }
    if operation.action != "add" {
        for name in &operation.skills {
            let records: Vec<_> = initial
                .skills
                .iter()
                .filter(|skill| &skill.name == name)
                .filter(|skill| operation.removal_source.is_none() || skill.cli_managed)
                .filter(|skill| {
                    operation
                        .update_selection
                        .as_ref()
                        .is_none_or(|selection| selection[name].paths.contains(&skill.path))
                })
                .collect();
            if records.is_empty()
                && operation.action == "remove"
                && operation.removal_source.is_some()
            {
                continue;
            }
            if records.is_empty() {
                return Err("Installation is missing or could not be fully inspected. Refresh before changing it.".into());
            }
            if operation.action == "update" {
                if records
                    .iter()
                    .any(|skill| !skill.updateable || skill.source != records[0].source)
                {
                    return Err("These installations have unknown, different or unsupported update sources. Preview the intended source and reinstall instead.".into());
                }
            } else {
                let agents = &removals
                    .iter()
                    .find(|plan| &plan.skill == name)
                    .ok_or("Missing removal plan.")?
                    .agents;
                if !records
                    .iter()
                    .any(|skill| skill.agents.iter().any(|id| agents.contains(id)))
                    || agents.iter().any(|id| {
                        records
                            .iter()
                            .filter(|skill| {
                                skill.agents.contains(id)
                                    && (skill.hermes_origin.is_none()
                                        || skill.cli_agents.contains(id))
                            })
                            .count()
                            > 1
                            && id != "eve"
                    })
                {
                    return Err("Skill is missing or ambiguous within a selected Agent. Refresh and inspect Agent directories.".into());
                }
            }
        }
    }
    let mut expected = BTreeMap::new();
    let mut expected_plugins = BTreeMap::new();
    let mut expected_downloads = BTreeMap::new();
    let mut direct_downloads = BTreeMap::new();
    let mut provider_digests = BTreeMap::new();
    let mut plugin_lock_expected = false;
    let mut alias_lock_expected = false;
    let mut eve_expected = BTreeMap::new();
    let mut eve_hashes = BTreeMap::new();
    if operation.action == "add" {
        let source = parsed_source(
            engine,
            operation.source.as_deref().ok_or("Missing source.")?,
        )?;
        plugin_lock_expected = operation.target.scope == "global" && source.owner_repo.is_some();
        alias_lock_expected = operation.rename.is_some()
            && (operation.target.scope == "project"
                || plugin_lock_expected
                || matches!(
                    source.source_type.as_str(),
                    "local" | "well-known" | "download"
                ));
        check_install_destination(engine, operation, &initial, &initial_lock, &source)?;
        let mut inspection = inspection_session::recheck(engine, operation)?;
        engine.filter_install(&operation.target, &mut inspection, &operation.agents)?;
        if inspection.skills.iter().any(|s| s.download_url.is_some())
            && operation.agents.iter().any(|id| id == "eve")
        {
            return Err("Eve destinations are not supported for downloadable sources; no installation was started.".into());
        }
        if !operation
            .skills
            .iter()
            .all(|name| inspection.skills.iter().any(|skill| &skill.name == name))
        {
            return Err("Source changed or selected skill is unavailable. Inspect again.".into());
        }
        if let Some(hashes) = &operation.source_hashes {
            if operation.skills.iter().any(|name| {
                inspection
                    .skills
                    .iter()
                    .find(|skill| &skill.name == name)
                    .is_none_or(|skill| {
                        hashes
                            .get(name)
                            .and_then(Option::as_ref)
                            .is_some_and(|hash| skill.selection_fingerprint.as_ref() != Some(hash))
                    })
            }) {
                return Err("Source content changed since preview. Inspect again before confirming installation.".into());
            }
        }
        dsh::validate_source(engine, operation, &inspection)?;
        for mut skill in inspection.skills {
            if !operation.skills.contains(&skill.name) {
                continue;
            }
            if let Some(name) = &operation.rename {
                skill.name = name.clone();
            }
            if let Some(digest) = &skill.download_digest {
                provider_digests.insert(skill.name.clone(), digest.clone());
            }
            if let Some(url) = skill
                .download_url
                .as_deref()
                .filter(|_| skill.download_source.is_none())
            {
                direct_downloads.insert(
                    skill.name.clone(),
                    (url.to_owned(), skill.fingerprint.clone()),
                );
            }
            if let (Some(url), Some(hash), Some(source)) = (
                &skill.download_url,
                &skill.fingerprint,
                &skill.download_source,
            ) {
                expected_downloads.insert(
                    skill.name.clone(),
                    (url.clone(), hash.clone(), source.clone()),
                );
            }
            expected_plugins.insert(skill.name.clone(), skill.plugin_name.clone());
            if operation.agents.iter().any(|id| id == "eve") {
                let signature = skill
                    .signature
                    .as_ref()
                    .ok_or("Eve source exceeds verification limits.")?;
                eve_expected.insert(skill.name.clone(), Some(eve::signature(engine, signature)?));
                eve_hashes.insert(
                    skill.name.clone(),
                    skill
                        .fingerprint
                        .clone()
                        .ok_or("Eve source hash is unavailable.")?,
                );
            }
            use sha2::{Digest, Sha256};
            expected.insert(
                skill.name,
                skill
                    .signature
                    .map(|bytes| TreeDigest::from(Sha256::digest(bytes))),
            );
        }
    }
    // A newly requested shared root must not silently absorb an existing copy.
    // Existing identical shared content can supply new links without a second entity.
    if operation.action == "add"
        && !operation.copy
        && operation.agents.iter().any(|id| id == "universal")
    {
        let root = operation
            .target
            .directory(&engine.home)?
            .join(".agents/skills");
        for (name, signature) in &expected {
            let folder = restoration::folder_name(name);
            let shared = root.join(&folder);
            if shared.symlink_metadata().is_ok()
                && (shared.is_symlink()
                    || signature.is_none()
                    || tree_digest(&shared) != *signature)
            {
                return Err("shared-install-conflict".into());
            }
            for agent in initial.agents.iter().filter(|a| {
                !a.shared_directory && a.id != "eve" && operation.agents.contains(&a.id)
            }) {
                let path = Path::new(&agent.path).join(&folder);
                if path.symlink_metadata().is_ok()
                    && (!path.is_symlink()
                        || !shared.is_dir()
                        || dunce::canonicalize(&path).ok() != dunce::canonicalize(&shared).ok())
                {
                    return Err("shared-install-conflict".into());
                }
            }
        }
    }
    // Arguments and the preview refer to source names. Everything observed
    // after the CLI runs (including preservation checks) uses installed names.
    let original = operation
        .rename
        .as_ref()
        .map(|_| operation.skills[0].as_str());
    let installed;
    let operation = if let Some(name) = &operation.rename {
        installed = Operation {
            skills: vec![name.clone()],
            ..operation.clone()
        };
        &installed
    } else {
        operation
    };
    let mut source_cache = SourceCache::default();
    let mut update_snapshots = BTreeMap::new();
    if operation.action == "update" {
        update_git::prepare(
            engine,
            &operation.target,
            &initial_lock,
            operation.skills.iter(),
            None,
            &mut source_cache,
        );
        for name in &operation.skills {
            update_snapshots.insert(
                name.clone(),
                source_snapshot_from_entry(
                    engine,
                    &operation.target,
                    name,
                    &initial_lock["skills"][name],
                    &mut source_cache,
                )
                .and_then(|snapshot| {
                    if let Some(selection) = &operation.update_selection {
                        update_scope::check_snapshot(
                            &selection[name],
                            &snapshot,
                            &initial_lock["skills"][name],
                            &operation.target,
                        )?;
                    }
                    // Upstream checks a blob by file but installs the full folder on update.
                    // Verify the selected file first, then compare the resulting full tree.
                    let entry = &initial_lock["skills"][name];
                    if entry["computedHashScope"] == "skill-file" {
                        let mut folder = entry.clone();
                        folder.as_object_mut().unwrap().remove("computedHashScope");
                        return source_snapshot_from_entry(
                            engine,
                            &operation.target,
                            name,
                            &folder,
                            &mut source_cache,
                        );
                    }
                    Ok(snapshot)
                }),
            );
        }
    }
    let mut batch_operation = operation.clone();
    if operation.action == "update" {
        batch_operation
            .skills
            .retain(|name| update_snapshots.get(name).is_some_and(Result::is_ok));
    }
    let batch = if operation.action == "add"
        || operation.action == "update"
            && operation.update_selection.is_none()
            && !batch_operation
                .skills
                .iter()
                .any(|name| initial_lock["skills"][name]["sourceType"] == "local")
            && skill_sync::automatic_targets_match(&initial, &batch_operation.skills)
            && !batch_operation.skills.is_empty()
            && !skill_sync::has_relations(engine, &operation.skills)?
    {
        let signatures = inventory_digests(&initial);
        let mut args = if operation.action == "add" {
            initial_args
        } else {
            operation_args_with_agents(engine, &batch_operation, Some(&initial.agents))?
        };
        let structured = operation.action == "update"
            || parsed_source(
                engine,
                operation.source.as_deref().ok_or("Missing source.")?,
            )?
            .source_type
                != "well-known";
        if structured {
            args.push("--json".into());
        }
        let internal = update_snapshots
            .values()
            .filter_map(|v| v.as_ref().ok())
            .any(|s| s.internal);
        if operation.action == "add" {
            engine.report_installation("installing", 0, operation.skills.len());
        }
        let output = engine.cli_with_internal(
            &args,
            &operation.target,
            internal,
            Some(&source_cache.updates),
        );
        if operation.action == "add" {
            engine.report_installation("verifying", 0, operation.skills.len());
        }
        let observed = engine.inventory(&operation.target);
        let after_signatures = observed.as_ref().map(inventory_digests).unwrap_or_default();
        let after_lock = engine.lock(&operation.target);
        Some(MutationBatch {
            skills: batch_operation.skills.clone(),
            before: initial.clone(),
            lock: initial_lock.clone(),
            signatures,
            after_signatures,
            after_lock,
            output,
            observed,
            structured,
        })
    } else {
        None
    };
    let mut items = Vec::new();
    let mut logs = String::new();
    if let Some(batch) = &batch {
        match &batch.output {
            Ok(output) => logs.push_str(&format!("{}\n{}\n", output.stdout, output.stderr)),
            Err(error) => logs.push_str(&format!("{error}\n")),
        }
    }
    let mut last_observed: Option<Result<Inventory, String>> = None;
    for (index, name) in operation.skills.iter().enumerate() {
        let before = match batch
            .as_ref()
            .map(|batch| Ok(batch.before.clone()))
            .unwrap_or_else(|| match &last_observed {
                None => Ok(initial.clone()),
                Some(result) => result
                    .clone()
                    .map(|inventory| lifecycle_inventory(inventory, &operation.action)),
            }) {
            Ok(inventory) => inventory,
            Err(error) => {
                logs.push_str(&format!("Cannot inspect remaining targets: {error}\n"));
                for remaining in &operation.skills[index..] {
                    items.push(ItemResult { skill: remaining.clone(), status: "uncertain".into(), message: "Not executed: current state could not be read. Refresh before retrying.".into(), removal: None, eve_paths: None, destination: None, agents: vec![] });
                }
                break;
            }
        };
        let snapshot = if operation.action == "update" {
            match update_snapshots
                .get(name)
                .cloned()
                .ok_or("Missing update inspection.")?
            {
                Ok(snapshot) => Some(snapshot),
                Err(error) => {
                    logs.push_str(&format!("{name}: {error}\n"));
                    items.push(ItemResult {
                        skill: name.clone(),
                        status: "failed".into(),
                        message: format!("Update not started: {error}"),
                        removal: None,
                        eve_paths: None,
                        destination: None,
                        agents: vec![],
                    });
                    continue;
                }
            }
        } else {
            None
        };
        let review = operation
            .update_selection
            .as_ref()
            .and_then(|selection| selection.get(name));
        let before_signatures: BTreeMap<_, _> = before
            .skills
            .iter()
            .filter(|skill| {
                (if let Some(batch) = &batch {
                    !batch.skills.contains(&skill.name)
                } else {
                    &skill.name != name
                }) || review.is_some_and(|selection| !selection.paths.contains(&skill.path))
                    || operation.removal_source.is_some() && !skill.cli_managed
                    || operation.action == "add"
                        && skill.agents.iter().any(|id| id == "eve")
                        && !eve::paths(operation, &engine.home, &skill.name).is_ok_and(|paths| {
                            paths.iter().any(|p| p.to_string_lossy() == skill.path)
                        })
            })
            .map(|skill| {
                (
                    (skill.name.clone(), skill.path.clone()),
                    match &batch {
                        Some(batch) => batch
                            .signatures
                            .get(&(skill.name.clone(), skill.path.clone()))
                            .cloned()
                            .flatten(),
                        None => tree_digest(Path::new(&skill.path)),
                    },
                )
            })
            .collect();
        let mut single = operation.clone();
        single.skills = vec![name.clone()];
        let before_lock = match &batch {
            Some(batch) => batch.lock.clone(),
            None if index == 0 && review.is_none() => initial_lock.clone(),
            None => engine.lock(&single.target)?,
        };
        let removal = if let Some(plan) = removals.iter().find(|plan| &plan.skill == name) {
            let current = removal_plan_with_lock(engine, &single, &before, &before_lock)?
                .into_iter()
                .next();
            let reviewed = current.as_ref().is_some_and(|current| {
                if current == plan {
                    return true;
                }
                let mut original = current.clone();
                original.lock_record = plan.lock_record.clone();
                original == *plan
                    && current.lock_record == before_lock["skills"][name]
                    && preserved_lock_entry(
                        engine,
                        &single.target,
                        &initial_lock,
                        &before_lock,
                        name,
                    )
            });
            if !reviewed {
                items.push(ItemResult {
                    skill: name.clone(),
                    status: "failed".into(),
                    message: "Not executed: removal targets changed. Refresh and confirm again."
                        .into(),
                    removal: None,
                    eve_paths: None,
                    destination: None,
                    agents: vec![],
                });
                continue;
            }
            single.agents = plan.agents.clone();
            current
        } else {
            None
        };
        let has_eve = single.agents.iter().any(|id| id == "eve")
            || before
                .skills
                .iter()
                .any(|s| s.name == *name && s.agents.iter().any(|id| id == "eve"));
        let mut removal_details = None;
        let output = match &batch {
            Some(batch) => batch.output.clone(),
            None => {
                if let Some(snapshot) = &snapshot {
                    let entry = &before_lock["skills"][name];
                    // Explicit add always writes. Preserve local edits on an unchanged source.
                    if let Some(selection) = review {
                        if !preserved_lock_entry(
                            engine,
                            &single.target,
                            &initial_lock,
                            &before_lock,
                            name,
                        ) {
                            Err("The update source changed. Check updates again.".into())
                        } else {
                            update_scope::install(
                                engine,
                                &single,
                                &before,
                                &before_lock,
                                selection,
                                snapshot,
                                &source_cache.updates,
                            )
                        }
                    } else if entry[revision_key(&single.target, entry)]
                        .as_str()
                        .is_some_and(|hash| {
                            snapshot.hashes.iter().any(|candidate| candidate == hash)
                        })
                    {
                        Ok(ProcessResult {
                            success: true,
                            stdout: String::new(),
                            stderr: String::new(),
                        })
                    } else {
                        skill_sync::update_args(engine, &single, &before, entry, None).and_then(
                            |args| {
                                engine.cli_with_internal(
                                    &args,
                                    &single.target,
                                    snapshot.internal,
                                    Some(&source_cache.updates),
                                )
                            },
                        )
                    }
                } else {
                    let mut args =
                        operation_args_with_agents(engine, &single, Some(&before.agents))?;
                    if single.action == "remove" {
                        args.push("--json".into());
                    }
                    engine.cli(&args, &single.target)
                }
            }
        };
        let observed = batch
            .as_ref()
            .map(|batch| batch.observed.clone())
            .unwrap_or_else(|| engine.inventory(&operation.target));
        let local_lock;
        let local_signatures;
        let (after_lock, after_signatures) = if let Some(batch) = &batch {
            (&batch.after_lock, &batch.after_signatures)
        } else {
            last_observed = Some(observed.clone());
            local_lock = engine.lock(&operation.target);
            local_signatures = observed.as_ref().map(inventory_digests).unwrap_or_default();
            (&local_lock, &local_signatures)
        };
        let (status, message) = match output {
            Ok(output) => {
                if batch.is_none() {
                    logs.push_str(&format!("{name}\n{}\n{}\n", output.stdout, output.stderr));
                }
                match &observed {
                    Ok(inventory) => {
                        let records: Vec<_> = inventory
                            .skills
                            .iter()
                            .filter(|skill| {
                                &skill.name == name
                                    && review.is_none_or(|r| r.paths.contains(&skill.path))
                                    && (operation.action != "update"
                                        || skill.source_type.as_deref() != Some("local-sync"))
                            })
                            .collect();
                        let matches =
                            |id: &String| records.iter().any(|skill| skill.agents.contains(id));
                        let other_skills_preserved =
                            before_signatures
                                .iter()
                                .all(|((other_name, path), signature)| {
                                    after_signatures
                                        .get(&(other_name.clone(), path.clone()))
                                        .is_some_and(|after| {
                                            signature.is_none() || after == signature
                                        })
                                });
                        let targets_preserved = before
                            .skills
                            .iter()
                            .filter(|skill| {
                                &skill.name == name
                                    && review.is_none_or(|r| r.paths.contains(&skill.path))
                            })
                            .all(|skill| {
                                skill
                                    .agents
                                    .iter()
                                    .filter(|id| !operation.agents.contains(id))
                                    .all(matches)
                            });
                        if let Some(plan) = &removal {
                            removal_details =
                                Some(removal_report(after_lock, plan, other_skills_preserved));
                        }
                        let verified = match operation.action.as_str() {
                            "add" => {
                                targets_preserved
                                    && (!alias_lock_expected
                                        || after_lock.as_ref().is_ok_and(|lock| {
                                            lock["skills"][name]["skillName"].as_str() == original
                                        }))
                                    && batch.as_ref().is_none_or(|batch| {
                                        after_lock.as_ref().is_ok_and(|lock| {
                                            batch.lock["skills"].as_object().is_none_or(|entries| {
                                                entries
                                                    .iter()
                                                    .filter(|(key, _)| {
                                                        !operation.skills.contains(key)
                                                    })
                                                    .all(|(key, _)| {
                                                        preserved_lock_entry(
                                                            engine,
                                                            &operation.target,
                                                            &batch.lock,
                                                            lock,
                                                            key,
                                                        )
                                                    })
                                            })
                                        })
                                    })
                                    && provider_digests.get(name).is_none_or(|digest| {
                                        after_lock.as_ref().is_ok_and(|lock| {
                                            lock["skills"][name]["wellKnownDigest"].as_str()
                                                == Some(digest)
                                        })
                                    })
                                    && direct_downloads.get(name).is_none_or(|(url, hash)| {
                                        after_lock.as_ref().is_ok_and(|lock| {
                                            let entry = &lock["skills"][name];
                                            let key = if single.target.scope == "global" {
                                                "skillFolderHash"
                                            } else {
                                                "computedHash"
                                            };
                                            entry["sourceType"] == "download"
                                                && entry["sourceUrl"] == url.as_str()
                                                && hash.is_some()
                                                && entry[key].as_str() == hash.as_deref()
                                        })
                                    })
                                    && expected_downloads.get(name).is_none_or(
                                        |(url, hash, source)| {
                                            provider::lock_matches(
                                                engine, &single, name, url, hash, source,
                                            )
                                        },
                                    )
                                    && (!plugin_lock_expected
                                        || after_lock.as_ref().is_ok_and(|lock| {
                                            expected_plugins.get(name)
                                                == Some(
                                                    &lock["skills"][name]["pluginName"]
                                                        .as_str()
                                                        .map(str::to_owned),
                                                )
                                        }))
                                    && operation.agents.iter().all(|id| {
                                        if id == "eve" {
                                            return eve::installed_matches(
                                                engine,
                                                &single,
                                                name,
                                                eve_expected.get(name).and_then(Option::as_ref),
                                                eve_hashes.get(name),
                                            );
                                        }
                                        records.iter().any(|skill| {
                                            skill.agents.contains(id)
                                                && expected
                                                    .get(name)
                                                    .and_then(Option::as_ref)
                                                    .is_none_or(|signature| {
                                                        after_signatures
                                                            .get(&(
                                                                skill.name.clone(),
                                                                skill.path.clone(),
                                                            ))
                                                            .and_then(Option::as_ref)
                                                            == Some(signature)
                                                    })
                                        })
                                    })
                            }
                            "remove" => removal_details.as_ref().is_some_and(|report| {
                                (report.paths.iter().any(|path| path.selected)
                                    || operation.removal_source.is_some()
                                        && report.paths.is_empty())
                                    && report
                                        .paths
                                        .iter()
                                        .filter(|path| path.selected)
                                        .all(|path| path.outcome == "removed")
                                    && report
                                        .paths
                                        .iter()
                                        .filter(|path| !path.selected)
                                        .all(|path| path.outcome == "retained")
                                    && (matches!(report.lock.as_str(), "removed" | "absent")
                                        || report.lock == "retained"
                                            && report
                                                .paths
                                                .iter()
                                                .any(|p| !p.selected && p.outcome == "retained"))
                            }),
                            "update" => snapshot.as_ref().is_some_and(|snapshot| {
                                let lock = after_lock.as_ref().ok();
                                let old = &before_lock["skills"][name];
                                let hash_key = revision_key(&operation.target, old);
                                targets_preserved
                                    && review.is_none_or(|selection| {
                                        selection.paths.iter().all(|path| {
                                            records.iter().any(|skill| &skill.path == path)
                                        }) && lock.is_some_and(|lock| {
                                            update_scope::preserved(
                                                engine,
                                                &single.target,
                                                name,
                                                &before_lock,
                                                lock,
                                                snapshot,
                                            )
                                        })
                                    })
                                    && records.iter().all(|current| {
                                        before.skills.iter().any(|previous| {
                                            previous.name == *name
                                                && previous.path == current.path
                                                && current
                                                    .cli_agents
                                                    .iter()
                                                    .all(|id| previous.cli_agents.contains(id))
                                        })
                                    })
                                    && lock.is_some_and(|lock| {
                                        let updated = &lock["skills"][name];
                                        updated["skillName"] == old["skillName"]
                                            && updated["ref"] == old["ref"]
                                            && (old["skillPath"].is_null()
                                                || updated["skillPath"] == old["skillPath"])
                                            && (old["commit"].is_null()
                                                || updated["commit"]
                                                    .as_str()
                                                    .is_some_and(is_commit))
                                    })
                                    && (!has_eve
                                        || snapshot.signature.as_ref().is_none_or(|signature| {
                                            eve::update_matches(
                                                engine,
                                                &single,
                                                name,
                                                &before_lock,
                                                signature,
                                            )
                                        }))
                                    && !records.is_empty()
                                    && (records.iter().all(|skill| {
                                        snapshot.signature.as_ref().is_none_or(|signature| {
                                            eve::content_matches(engine, skill, signature)
                                        })
                                    }) || lock.as_ref().is_some_and(|lock| {
                                        lock["skills"][name] == before_lock["skills"][name]
                                    }))
                                    && lock
                                        .as_ref()
                                        .and_then(|lock| lock["skills"][name][hash_key].as_str())
                                        .is_some_and(|hash| {
                                            snapshot
                                                .hashes
                                                .iter()
                                                .any(|candidate| candidate == hash)
                                        })
                            }),
                            _ => false,
                        } && other_skills_preserved;
                        let structured = operation.action == "remove"
                            || batch.as_ref().is_some_and(|batch| batch.structured);
                        let reported = if structured {
                            let rows =
                                serde_json::from_str::<Vec<serde_json::Value>>(&output.stdout)
                                    .unwrap_or_default();
                            let mut matches = rows
                                .iter()
                                .filter(|item| item["name"].as_str() == Some(name));
                            matches
                                .next()
                                .filter(|_| matches.next().is_none())
                                .is_some_and(|row| match operation.action.as_str() {
                                    "remove" => {
                                        if let Some(report) = &mut removal_details {
                                            report.kept_by_agents =
                                                serde_json::from_value(row["keptByAgents"].clone())
                                                    .unwrap_or_default();
                                        }
                                        row["status"] == "removed"
                                    }
                                    "update" => matches!(
                                        row["status"].as_str(),
                                        Some("updated" | "up_to_date")
                                    ),
                                    _ => row["status"] == "installed",
                                })
                        } else {
                            output.success
                        };
                        if verified && reported {
                            (
                                "complete",
                                "Selected targets and applicable source records observed after execution.",
                            )
                        } else if removal_details.as_ref().is_some_and(|report| {
                            report.paths.iter().any(|path| {
                                path.selected
                                    && matches!(
                                        path.outcome.as_str(),
                                        "retained" | "broken" | "changed"
                                    )
                            })
                        }) {
                            ("failed", "One or more selected paths still exist. Review the actual removal results.")
                        } else if !output.success {
                            ("failed", "Upstream execution failed; actual inventory refreshed. Review logs and installed state.")
                        } else {
                            ("uncertain", "The observed content, target relationships or lock record do not fully confirm this operation. Review actual state before retrying.")
                        }
                    }
                    Err(error) => {
                        logs.push_str(&format!("Refresh failed: {error}\n"));
                        ("uncertain", "Cannot refresh actual state. Do not assume failure or retry automatically.")
                    }
                }
            }
            Err(error) => {
                logs.push_str(&format!("{name}: {error}\n"));
                ("uncertain", "Execution outcome could not be confirmed. Refresh actual state before retrying.")
            }
        };
        if removal_details.is_none() {
            if let Some(plan) = &removal {
                removal_details = Some(removal_report(after_lock, plan, false));
            }
        }
        let mut message = message;
        let mut copies = Vec::new();
        if status == "complete"
            && operation.action == "add"
            && !operation.copy
            && operation.agents.iter().any(|id| {
                before
                    .agents
                    .iter()
                    .any(|a| &a.id == id && a.shared_directory)
            })
        {
            let folder = restoration::folder_name(name);
            copies = before
                .agents
                .iter()
                .filter(|a| {
                    !a.shared_directory && a.id != "eve" && operation.agents.contains(&a.id)
                })
                .filter(|a| {
                    Path::new(&a.path)
                        .join(&folder)
                        .symlink_metadata()
                        .is_ok_and(|m| m.is_dir() && !m.is_symlink())
                })
                .map(|a| a.id.clone())
                .collect();
            if !copies.is_empty() {
                message = "link-fallback-copy";
            }
        }
        items.push(ItemResult {
            skill: name.clone(),
            status: status.into(),
            message: message.into(),
            removal: removal_details,
            destination: None,
            agents: copies,
            eve_paths: if has_eve && single.action != "remove" {
                let paths = if single.action == "add" {
                    eve::paths(&single, &engine.home, name).unwrap_or_default()
                } else {
                    eve::recorded_paths(&single.target, &engine.home, name, &before_lock)
                };
                let converted = snapshot
                    .as_ref()
                    .and_then(|s| s.signature.as_ref())
                    .and_then(|signature| eve::signature(engine, signature).ok());
                Some(eve::observations(
                    engine,
                    paths,
                    if single.action == "add" {
                        eve_expected.get(name).and_then(Option::as_ref)
                    } else {
                        converted.as_ref()
                    },
                ))
            } else {
                None
            },
        });
        if operation.action == "add" {
            engine.report_installation("verifying", items.len(), operation.skills.len());
        }
    }
    let actual = match (batch, last_observed) {
        (Some(batch), _) => batch.observed.ok(),
        (None, Some(observed)) => observed.ok(),
        (None, None) => Some(initial_observed),
    };
    if matches!(operation.action.as_str(), "add" | "update") {
        if let Some(actual) = actual
            .clone()
            .map(|inventory| lifecycle_inventory(inventory, &operation.action))
        {
            for item in items.iter().filter(|item| item.status == "complete") {
                if operation.action == "update"
                    && update_snapshots
                        .get(&item.skill)
                        .and_then(|result| result.as_ref().ok())
                        .is_some_and(|source| {
                            actual
                                .skills
                                .iter()
                                .filter(|skill| skill.name == item.skill)
                                .any(|skill| {
                                    source.signature.as_ref().is_none_or(|signature| {
                                        !eve::content_matches(engine, skill, signature)
                                    })
                                })
                        })
                {
                    continue; // An upstream no-op retains user edits; never adopt them as clean source contents.
                }
                if let Err(error) =
                    update_safety::remember(engine, &operation.target, &item.skill, &actual)
                {
                    logs.push_str(&format!(
                        "Content verified, but update baseline could not be saved: {error}\n"
                    ));
                }
            }
        }
    }
    if operation.update_selection.is_none()
        && matches!(operation.action.as_str(), "update" | "remove")
    {
        let sources: Vec<_> = initial
            .skills
            .iter()
            .filter(|s| {
                items
                    .iter()
                    .any(|i| i.skill == s.name && i.status == "complete")
            })
            .map(|s| s.path.clone())
            .collect();
        match skill_sync::propagate(engine, &sources) {
            Ok(related) => items.extend(related),
            Err(error) => items.push(ItemResult {
                skill: operation.skills.join(", "),
                status: "failed".into(),
                message: error,
                removal: None,
                eve_paths: None,
                destination: None,
                agents: vec![],
            }),
        }
    }
    Ok(OperationResult {
        items,
        inventory: if skill_sync::has_store(engine)
            && matches!(operation.action.as_str(), "update" | "remove")
        {
            engine.inventory(&operation.target).ok()
        } else {
            actual
        },
        logs,
    })
}

#[derive(Clone, PartialEq)]
struct SourceSnapshot {
    commit: Option<String>,
    internal: bool,
    signature: Option<Vec<u8>>,
    hashes: Vec<String>,
}
#[derive(Default)]
struct SourceCache {
    updates: update_git::Prepared,
    commits: BTreeMap<PathBuf, String>,
    locations: BTreeMap<String, Result<GitSource, String>>,
    checkouts: BTreeMap<String, Result<TemporaryDirectory, String>>,
    refresh: bool,
    checked: BTreeSet<String>,
    restoration: Option<restoration::Prepared>,
    documents: BTreeMap<String, DocumentMetadata>,
}
impl SourceCache {
    fn warm(&mut self, engine: &Engine, locations: Vec<GitSource>) -> Result<(), String> {
        self.commits.clear();
        let unique: BTreeMap<String, GitSource> = locations
            .into_iter()
            .map(|location| {
                Ok((
                    serde_json::to_string(&(location.url.clone(), location.reference.clone()))
                        .map_err(|e| e.to_string())?,
                    location,
                ))
            })
            .collect::<Result<_, String>>()?;
        let mut pending = unique.into_iter();
        loop {
            let batch: Vec<_> = pending
                .by_ref()
                .take(6)
                .map(|(key, location)| {
                    let previous = self.checkouts.remove(&key);
                    (key, location, previous)
                })
                .collect();
            if batch.is_empty() {
                break;
            }
            let refresh = self.refresh;
            let values = thread::scope(|scope| {
                batch
                    .into_iter()
                    .map(|(key, location, previous)| {
                        scope.spawn(move || {
                            let value = match previous {
                                Some(Ok(checkout)) => {
                                    if refresh {
                                        inspection_session::refresh(
                                            engine,
                                            &checkout.0.join("repo"),
                                            &location,
                                        )
                                        .map(|_| checkout)
                                    } else {
                                        Ok(checkout)
                                    }
                                }
                                Some(Err(error)) if !refresh => Err(error),
                                _ => clone_repository(engine, &location),
                            };
                            (key, value)
                        })
                    })
                    .collect::<Vec<_>>()
                    .into_iter()
                    .map(|task| task.join().map_err(|_| "Source check failed.".to_string()))
                    .collect::<Result<Vec<_>, String>>()
            })?;
            for (key, value) in values {
                self.checked.insert(key.clone());
                self.checkouts.insert(key, value);
            }
        }
        Ok(())
    }
    fn checkout(
        &mut self,
        engine: &Engine,
        location: &GitSource,
    ) -> Result<&TemporaryDirectory, String> {
        let key = serde_json::to_string(&(location.url.clone(), location.reference.clone()))
            .map_err(|e| e.to_string())?;
        let cached = self.checkouts.get(&key).is_some_and(|value| value.is_ok());
        let recheck = self.refresh && self.checked.insert(key.clone());
        if recheck && self.checkouts.get(&key).is_some_and(|value| value.is_err()) {
            self.checkouts.remove(&key);
        }
        let checkout = self
            .checkouts
            .entry(key.clone())
            .or_insert_with(|| clone_repository(engine, location))
            .as_ref()
            .map_err(Clone::clone)?;
        if recheck && cached {
            self.commits.clear();
            inspection_session::refresh(engine, &checkout.0.join("repo"), location)?;
        }
        Ok(checkout)
    }
}
fn is_commit(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

// Only restoration and local Diff use a commit. Update discovery follows ref.
fn installed_source(
    entry: &serde_json::Value,
) -> Result<std::borrow::Cow<'_, serde_json::Value>, String> {
    if entry["commit"].is_null() {
        return Ok(std::borrow::Cow::Borrowed(entry));
    }
    let commit = entry["commit"]
        .as_str()
        .filter(|s| is_commit(s))
        .ok_or("Invalid recorded Git commit.")?;
    let mut pinned = entry.clone();
    pinned["ref"] = commit.into();
    Ok(std::borrow::Cow::Owned(pinned))
}

fn source_location(
    engine: &Engine,
    entry: &serde_json::Value,
    cache: &mut SourceCache,
) -> Result<GitSource, String> {
    let source = update_scope::git_address(entry)
        .ok_or("A complete Git source address is required. Preview the original source again.")?;
    let location = cache
        .locations
        .entry(source.clone())
        .or_insert_with(|| parsed_git_location(&parsed_source(engine, &source)?))
        .as_ref()
        .map_err(Clone::clone)?;
    let mut location = location.clone();
    if entry["ref"]
        .as_str()
        .is_some_and(|r| r.is_empty() || r.starts_with('-') || r.chars().any(char::is_control))
    {
        return Err("Invalid locked Git reference.".into());
    }
    location.reference = entry["ref"]
        .as_str()
        .map(str::to_owned)
        .or(location.reference);
    Ok(location)
}
fn source_document(
    engine: &Engine,
    entry: &serde_json::Value,
    cache: &mut SourceCache,
) -> Result<(PathBuf, PathBuf), String> {
    let location = source_location(engine, entry, cache)?;
    let checkout = cache.checkout(engine, &location)?;
    let root = dunce::canonicalize(checkout.0.join("repo")).map_err(|e| e.to_string())?;
    let document = entry["skillPath"]
        .as_str()
        .filter(|p| !p.is_empty())
        .ok_or("No source skill path was recorded. Preview and reinstall the source.")?;
    let document = contained_path(&root, document)?;
    let folder = document
        .parent()
        .ok_or("Invalid source skill path.")?
        .to_path_buf();
    Ok((root, folder))
}

fn prefetch_source_documents<'a>(
    engine: &Engine,
    entries: impl Iterator<Item = &'a serde_json::Value>,
    cache: &mut SourceCache,
) {
    let paths: BTreeSet<_> = entries
        .filter_map(|entry| source_document(engine, entry, cache).ok())
        .map(|(_, folder)| folder.to_string_lossy().into_owned())
        .collect();
    if let Ok(documents) = engine.documents(&paths.into_iter().collect::<Vec<_>>()) {
        cache.documents.extend(documents);
    }
}

// The upstream formatter rewrites only the top-level SKILL.md of an alias.
fn renamed_document(
    engine: &Engine,
    folder: &Path,
    name: &str,
    signature: Option<&[u8]>,
) -> Result<(Vec<u8>, String), String> {
    if restoration::folder_name(name) != name || name.is_empty() {
        return Err("Invalid installed skill alias.".into());
    }
    let mut files = document_diff::files(signature.ok_or("Cannot verify the renamed skill.")?)?;
    let result = run_process(
        engine
            .command(&engine.node, &engine.home)
            .arg(engine.resources.join("inspect-skill-documents.mjs"))
            .arg("--renamed")
            .arg(folder)
            .arg(name),
    )?;
    if !result.success {
        return Err("Cannot verify the renamed skill document.".into());
    }
    #[derive(Deserialize)]
    struct Renamed {
        content: String,
        hash: String,
    }
    let renamed: Renamed = serde_json::from_str(&result.stdout).map_err(|e| e.to_string())?;
    *files
        .get_mut("SKILL.md")
        .ok_or("Missing renamed skill document.")? = renamed.content.into_bytes();
    // Match visit_signature's directory traversal order (by component).
    let mut files: Vec<_> = files.into_iter().collect();
    files.sort_by(|a, b| Path::new(&a.0).cmp(Path::new(&b.0)));
    let mut result = Vec::new();
    for (name, bytes) in files {
        for field in [name.as_bytes(), bytes.as_slice()] {
            result.extend_from_slice(&(field.len() as u64).to_le_bytes());
            result.extend_from_slice(field);
        }
    }
    Ok((result, renamed.hash))
}

fn source_snapshot_from_entry(
    engine: &Engine,
    target: &Target,
    name: &str,
    entry: &serde_json::Value,
    cache: &mut SourceCache,
) -> Result<SourceSnapshot, String> {
    if entry["sourceType"] == "well-known" {
        return provider::snapshot(engine, target, name);
    }
    if entry["sourceType"] == "local" {
        return restoration::local_snapshot(engine, target, name, entry);
    }
    let (root, folder) = source_document(engine, entry, cache)?;
    let key = folder.to_string_lossy().into_owned();
    let inspected;
    let metadata = if let Some(metadata) = cache.documents.get(&key) {
        Some(metadata)
    } else {
        inspected = engine.documents(std::slice::from_ref(&key))?;
        inspected.get(&key)
    };
    let metadata = metadata.ok_or("Source document could not be inspected.")?;
    let source_name = entry["skillName"].as_str().unwrap_or(name);
    if metadata.name.as_deref() != Some(source_name) {
        return Err("The recorded source skill was removed or renamed. Inspect the source before reinstalling.".into());
    }
    if entry["computedHashScope"] == "skill-file" {
        if folder != root || entry["skillPath"] != "SKILL.md" {
            return Err("Unexpected single-file skill path.".into());
        }
        let mut command = engine.command(&engine.node, &engine.home);
        command
            .arg(engine.resources.join("inspect-skill-documents.mjs"))
            .arg("--root-file")
            .arg(&folder);
        if source_name != name {
            command.arg(name);
        }
        let output = run_process(&mut command)?;
        if !output.success {
            return Err("Cannot verify the root skill file.".into());
        }
        let file: serde_json::Value =
            serde_json::from_str(&output.stdout).map_err(|e| e.to_string())?;
        let bytes = file["content"]
            .as_str()
            .ok_or("Missing skill content.")?
            .as_bytes();
        let mut signature = Vec::new();
        for field in [b"SKILL.md".as_slice(), bytes] {
            signature.extend_from_slice(&(field.len() as u64).to_le_bytes());
            signature.extend_from_slice(field);
        }
        let head = inspection_session::git(engine, &root, &["rev-parse", "--verify", "HEAD"])?;
        return Ok(SourceSnapshot {
            commit: Some(head.trim().to_owned()),
            internal: metadata.internal,
            signature: Some(signature),
            hashes: vec![file["hash"]
                .as_str()
                .ok_or("Missing skill hash.")?
                .to_owned()],
        });
    }
    let mut hashes = vec![metadata
        .hash
        .clone()
        .ok_or("Source exceeds verification limits.")?];
    if let Some(legacy) = &metadata.legacy_hash {
        hashes.push(legacy.clone());
    }
    let commit = if let Some(commit) = cache.commits.get(&root) {
        commit.clone()
    } else {
        let head = inspection_session::git(engine, &root, &["rev-parse", "--verify", "HEAD"])?;
        let head = head.trim().to_owned();
        cache.commits.insert(root.clone(), head.clone());
        head
    };
    let mut signature = source_install_signature(&folder);
    if source_name != name {
        let (renamed, hash) = renamed_document(engine, &folder, name, signature.as_deref())?;
        signature = Some(renamed);
        if target.scope == "project" {
            hashes = vec![hash];
        }
    }
    if target.scope == "global" && entry["sourceType"] == "github" {
        let relative = folder
            .strip_prefix(&root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let object = if relative.is_empty() {
            "HEAD^{tree}".into()
        } else {
            format!("HEAD:{relative}")
        };
        let output = run_process(engine.command(Path::new("git"), &root).args([
            "rev-parse",
            "--verify",
            &object,
        ]))?;
        if !output.success {
            return Err("Cannot inspect source tree identity.".into());
        }
        // Upstream falls back to its SHA-256 folder hash when the GitHub tree API is unavailable.
        hashes.push(output.stdout.trim().into());
        if relative.is_empty() {
            // The original GitHub API path may record the root commit as tree.sha;
            // its clone fallback records HEAD^{tree}. Both identify this checkout.
            hashes.insert(1, commit.clone());
        }
    }
    Ok(SourceSnapshot {
        commit: Some(commit),
        internal: metadata.internal,
        signature,
        hashes,
    })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    installation: Option<String>,
    targets: Option<String>,
    latest_commit: Option<String>,
    current_revision: Option<String>,
    latest_revision: Option<String>,
    local_state: String,
    skill: String,
    status: String,
    message: String,
}
fn can_check_skill_source(inventory: &Inventory, skill: &Skill) -> bool {
    skill.updateable
        && inventory
            .skills
            .iter()
            .filter(|record| {
                record.name == skill.name
                    && record.cli_managed
                    && record.source_type.as_deref() != Some("local-sync")
            })
            .all(|record| record.source == skill.source && record.updateable)
}

fn revision_key(target: &Target, entry: &serde_json::Value) -> &'static str {
    if entry["sourceType"] == "well-known" {
        "wellKnownDigest"
    } else if target.scope == "global" {
        "skillFolderHash"
    } else {
        "computedHash"
    }
}
fn check_skill_update(
    engine: &Engine,
    target: &Target,
    skill: &Skill,
    inventory: &Inventory,
    lock: &serde_json::Value,
    source_cache: &mut SourceCache,
    website: Option<&Result<serde_json::Value, String>>,
) -> UpdateStatus {
    if skill.source_type.as_deref() == Some("local-sync") {
        if let Some(status) = skill_sync::status(engine, target, &skill.name) {
            return status;
        }
    }
    let entry = &lock["skills"][&skill.name];
    let current_revision = entry[revision_key(target, entry)]
        .as_str()
        .map(str::to_owned);
    let mut latest_revision = None;
    let mut latest_commit = None;
    let installation = skill.update_origin.as_ref().map(|o| o.id.clone());
    let result = if entry["sourceType"] == "well-known" && can_check_skill_source(inventory, skill)
    {
        let original = entry["skillName"].as_str().unwrap_or(&skill.name);
        let published = website
            .and_then(|result| result.as_ref().ok())
            .map(|index| &index[original]);
        if published.is_some_and(|item| item["removed"] == true) {
            return UpdateStatus {
                installation, targets: None, latest_commit, current_revision, latest_revision,
                local_state: update_safety::state(engine, target, &skill.name, inventory),
                skill: skill.name.clone(), status: "removed".into(),
                message: "The source no longer provides this skill. Installed files are retained; use Uninstall to review their removal.".into(),
            };
        }
        published
            .and_then(|item| item["digest"].as_str())
            .filter(|digest| !digest.is_empty())
            .map(|digest| SourceSnapshot {
                commit: None,
                internal: false,
                signature: None,
                hashes: vec![digest.to_owned()],
            })
            .ok_or_else(|| {
                published
                    .and_then(|item| item["error"].as_str())
                    .unwrap_or("Cannot read discovery index.")
                    .to_owned()
            })
    } else if can_check_skill_source(inventory, skill) {
        if let Some(snapshot) = source_cache.updates.unchanged.remove(&skill.name) {
            Ok(snapshot)
        } else {
            source_snapshot_from_entry(engine, target, &skill.name, entry, source_cache)
        }
    } else {
        Err(if entry["sourceType"] == "well-known" {
            "Download sources cannot be checked automatically. Preview the discovery source and confirm installation again to refresh content.".into()
        } else {
            "No reliable update record. Preview and reinstall the source, or use the original CLI."
                .into()
        })
    };
    let mut observed_local = None;
    let (status, message) = match result {
        Ok(snapshot) => {
            latest_commit = snapshot.commit;
            // Compare and present identities produced by the same upstream hash scheme.
            latest_revision = snapshot
                .hashes
                .iter()
                .find(|hash| Some(hash.as_str()) == current_revision.as_deref())
                .or_else(|| {
                    snapshot
                        .hashes
                        .iter()
                        .find(|hash| Some(hash.len()) == current_revision.as_ref().map(String::len))
                })
                .or_else(|| snapshot.hashes.first())
                .cloned();
            let recorded = current_revision.as_deref();
            if !recorded
                .is_some_and(|hash| snapshot.hashes.iter().any(|candidate| candidate == hash))
            {
                (
                    "available",
                    "Source content has changed; updating may affect multiple Agents.".into(),
                )
            } else if snapshot.signature.is_none() {
                ("current", "The installed source version is current.".into())
            } else if inventory
                .skills
                .iter()
                .filter(|record| {
                    record.name == skill.name && record.source_type.as_deref() != Some("local-sync")
                })
                .all(|record| {
                    snapshot.signature.as_ref().is_some_and(|signature| {
                        update_safety::content_matches(engine, record, signature)
                    })
                })
            {
                {
                    let _ = update_safety::remember(engine, target, &skill.name, inventory);
                    ("current", "Source and installed content match.".into())
                }
            } else {
                observed_local = Some(
                    if inventory
                        .skills
                        .iter()
                        .filter(|record| {
                            record.name == skill.name
                                && record.source_type.as_deref() != Some("local-sync")
                        })
                        .all(|record| tree_digest(Path::new(&record.path)).is_some())
                    {
                        "modified"
                    } else {
                        "unverified"
                    }
                    .to_string(),
                );
                ("current", "The source is unchanged; installed content differs. Review local edits before updating.".into())
            }
        }
        Err(error) => ("unknown", error),
    };
    UpdateStatus {
        targets: (status == "available" && installation.is_some())
            .then(|| update_scope::targets(inventory, &skill.name)),
        installation,
        latest_commit,
        current_revision,
        latest_revision,
        local_state: observed_local
            .unwrap_or_else(|| update_safety::state(engine, target, &skill.name, inventory)),
        skill: skill.name.clone(),
        status: status.into(),
        message,
    }
}

#[cfg(test)]
fn check_updates(engine: &Engine, target: &Target) -> Result<Vec<UpdateStatus>, String> {
    check_selected_updates(engine, target, None)
}

#[cfg(test)]
fn check_selected_updates(
    engine: &Engine,
    target: &Target,
    installations: Option<&BTreeSet<String>>,
) -> Result<Vec<UpdateStatus>, String> {
    check_updates_in_scope(engine, target, installations, None)
}

fn check_updates_in_scope(
    engine: &Engine,
    target: &Target,
    installations: Option<&BTreeSet<String>>,
    skills: Option<&BTreeSet<String>>,
) -> Result<Vec<UpdateStatus>, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let inventory = engine.inventory(target)?;
    let lock = engine.lock(target)?;
    let mut checked = std::collections::BTreeSet::new();
    let mut sources = BTreeMap::<String, Vec<(usize, &Skill)>>::new();
    let mut ordered: Vec<_> = inventory.skills.iter().enumerate().collect();
    ordered.sort_by_key(|(_, s)| {
        if s.cli_managed && s.updateable {
            0
        } else if s.source_type.as_deref() == Some("local-sync") {
            1
        } else {
            2
        }
    });
    for (index, skill) in ordered {
        if skills.is_some_and(|names| !names.contains(&skill.name)) {
            continue;
        }
        if let Some(ids) = installations {
            let Some(origin) = skill.update_origin.as_ref() else {
                continue;
            };
            if !skill.cli_managed
                || !ids.contains(&origin.id)
                || update_scope::origin(target, &skill.name, &lock["skills"][&skill.name])
                    .is_none_or(|current| current.id != origin.id)
            {
                continue;
            }
        }
        if !checked.insert(skill.name.clone()) {
            continue;
        }
        let entry = &lock["skills"][&skill.name];
        let source = entry["sourceUrl"]
            .as_str()
            .or_else(|| entry["source"].as_str())
            .unwrap_or("");
        let website = (entry["sourceType"] == "well-known")
            .then(|| provider::reinstall_source(entry))
            .flatten();
        let key = serde_json::to_string(&(
            website.as_deref(),
            website.is_none().then_some(source),
            entry["ref"].as_str(),
        ))
        .map_err(|e| e.to_string())?;
        sources.entry(key).or_default().push((index, skill));
    }
    if installations.is_some_and(|ids| ids.len() != checked.len()) {
        return Err("An installation or source changed. Refresh before checking updates.".into());
    }
    let groups: Vec<_> = sources.into_values().collect();
    let next = AtomicUsize::new(0);
    // Independent sources may perform network I/O together. Keep skills from
    // one source in one worker so repository and failure caches stay shared.
    let mut statuses = thread::scope(|scope| {
        let workers: Vec<_> = (0..groups.len().min(6))
            .map(|_| {
                scope.spawn(|| {
                    let mut output = Vec::new();
                    loop {
                        let mut cache = SourceCache::default();
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(group) = groups.get(index) else {
                            break;
                        };
                        update_git::prepare(
                            engine,
                            target,
                            &lock,
                            group
                                .iter()
                                .filter(|(_, skill)| can_check_skill_source(&inventory, skill))
                                .map(|(_, skill)| &skill.name),
                            Some(&inventory),
                            &mut cache,
                        );
                        let start = output.len();
                        let website_names: BTreeSet<_> = group
                            .iter()
                            .filter_map(|(_, skill)| {
                                let entry = &lock["skills"][&skill.name];
                                (entry["sourceType"] == "well-known"
                                    && can_check_skill_source(&inventory, skill))
                                .then(|| entry["skillName"].as_str().unwrap_or(&skill.name))
                            })
                            .collect();
                        let website = if website_names.is_empty() {
                            None
                        } else {
                            provider::reinstall_source(&lock["skills"][&group[0].1.name]).map(
                                |source| provider::check_index(engine, &source, &website_names),
                            )
                        };
                        for (position, skill) in group {
                            output.push((
                                *position,
                                check_skill_update(
                                    engine,
                                    target,
                                    skill,
                                    &inventory,
                                    &lock,
                                    &mut cache,
                                    website.as_ref(),
                                ),
                            ));
                        }
                        if output[start..]
                            .iter()
                            .any(|(_, status)| status.status == "available")
                        {
                            update_git::retain(engine, target, cache);
                        }
                    }
                    output
                })
            })
            .collect();
        let mut output = Vec::new();
        for worker in workers {
            output.extend(
                worker
                    .join()
                    .map_err(|_| "An update check worker failed. Check again.")?,
            );
        }
        Ok::<_, String>(output)
    })?;
    statuses.sort_by_key(|(position, _)| *position);
    Ok(statuses
        .into_iter()
        .map(|(_, mut status)| {
            if installations.is_none() && status.status == "current" {
                if let Some(local) = skill_sync::status(engine, target, &status.skill) {
                    if local.status != "current" {
                        status = local
                    }
                }
            }
            status
        })
        .collect())
}

#[tauri::command]
pub async fn upstream_agents(app: AppHandle, target: Target) -> Result<Vec<Agent>, String> {
    tauri::async_runtime::spawn_blocking(move || Engine::from_app(&app)?.agents(&target))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn upstream_inventory(
    app: AppHandle,
    target: Target,
    dsh_context_key: Option<String>,
    fresh: Option<bool>,
) -> Result<Inventory, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inventory_cache::read(
            &Engine::from_app(&app)?,
            &target,
            dsh_context_key.as_deref(),
            fresh.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn upstream_inspect(
    app: AppHandle,
    webview: tauri::Webview,
    source: String,
    config_target: Option<Target>,
    config_version: Option<String>,
    include_internal: Option<bool>,
    session_id: Option<String>,
    on_progress: Option<JavaScriptChannelId>,
) -> Result<Inspection, String> {
    let progress = on_progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let mut engine = Engine::from_app(&app)?;
        engine.progress = progress;
        engine.report_installation("checking", 0, 0);
        if let Some(version) = config_version {
            engine.configure_install(
                config_target
                    .as_ref()
                    .ok_or("Missing configuration scope.")?,
                &version,
            )?;
        }
        let mut inspection = inspection_session::inspect(
            &engine,
            &source,
            include_internal.unwrap_or(false),
            session_id.as_deref(),
        )?;
        if let Some(target) = config_target {
            if let Err(error) = engine.filter_install(&target, &mut inspection, &[]) {
                if let Some(id) = &inspection.session_id {
                    let _ = inspection_session::release(&engine, id);
                }
                return Err(error);
            }
        }
        Ok(inspection)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn upstream_removal_plan(
    app: AppHandle,
    operation: Operation,
) -> Result<Vec<RemovalPlan>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = Engine::from_app(&app)?;
        plan_removal(&engine, &operation)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn plan_removal(engine: &Engine, operation: &Operation) -> Result<Vec<RemovalPlan>, String> {
    if operation.action != "remove" {
        return Err("Choose a removal operation.".into());
    }
    let inventory = engine.inventory_context(&operation.target, None)?;
    operation_args_with_agents(engine, operation, Some(&inventory.agents))?;
    removal_plan(engine, operation, &inventory)
}

#[tauri::command]
pub async fn upstream_apply(
    app: AppHandle,
    webview: tauri::Webview,
    operation: Operation,
    config_version: Option<String>,
    on_progress: Option<JavaScriptChannelId>,
    dsh_context_key: Option<String>,
) -> Result<OperationResult, String> {
    if operation.action == "remove" && operation.removals.is_none() {
        return Err("Review the removal plan before confirming uninstall.".into());
    }
    if operation.action == "add" && operation.source_hashes.is_none() {
        return Err("Inspect the source before confirming installation.".into());
    }
    let progress = on_progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let mut engine = Engine::from_app(&app)?;
        engine.progress = progress;
        if let Some(version) = config_version {
            if operation.action != "add" || operation.sync_origin.is_some() {
                return Err("Invalid configuration scope.".into());
            }
            engine.configure_install(&operation.target, &version)?;
        }
        let mut result = apply(&engine, &operation)?;
        if let (Some(inventory), Some(context)) =
            (&mut result.inventory, dsh_context_key.as_deref())
        {
            let observed = dsh::inspect_context(&engine, &operation.target, Some(context));
            inventory.skills.retain(|skill| {
                skill.dsh_state.is_none() || skill.agents.iter().any(|agent| agent != dsh::ID)
            });
            for skill in &mut inventory.skills {
                skill.dsh_state = None;
                skill.agents.retain(|agent| agent != dsh::ID);
                skill.cli_agents.retain(|agent| agent != dsh::ID);
            }
            dsh::augment_observed(inventory, observed);
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn upstream_check_updates(
    app: AppHandle,
    target: Target,
    installations: Option<BTreeSet<String>>,
    skills: Option<BTreeSet<String>>,
) -> Result<Vec<UpdateStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_updates_in_scope(
            &Engine::from_app(&app)?,
            &target,
            installations.as_ref(),
            skills.as_ref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
// Refresh only local edit status; returning to the app must not clone sources again.
#[tauri::command]
pub async fn upstream_update_local_states(
    app: AppHandle,
    target: Target,
    skills: Vec<String>,
) -> Result<BTreeMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = Engine::from_app(&app)?;
        update_local_states(&engine, &target, &skills)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn update_local_states(
    engine: &Engine,
    target: &Target,
    skills: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let inventory = engine.inventory_context(target, None)?;
    let requested = skills.iter().collect::<BTreeSet<_>>();
    let names = inventory
        .skills
        .iter()
        .filter(|skill| skill.cli_managed && requested.contains(&skill.name))
        .map(|skill| skill.name.as_str())
        .collect::<BTreeSet<_>>();
    Ok(update_safety::states(engine, target, names, &inventory))
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDocumentInfo {
    plugin_version: Option<String>,
    source_directory: Option<String>,
    revision: Option<String>,
    local_state: Option<String>,
    content: String,
    version: Option<String>,
}
#[tauri::command]
pub async fn upstream_document(
    app: AppHandle,
    target: Target,
    path: String,
    dsh_context_key: Option<String>,
    codex_native: Option<bool>,
    dsh_native: Option<bool>,
) -> Result<SkillDocumentInfo, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<SkillDocumentInfo, String> {
        let engine = Engine::from_app(&app)?;
        read_inventory_document(
            &engine,
            &target,
            path,
            dsh_context_key,
            codex_native,
            dsh_native,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

// Keep display metadata independent of the lock revision used by sync and updates.
fn declared_version(engine: &Engine, content: &str) -> Result<Option<String>, String> {
    worker::call(engine, "skill-version", serde_json::json!([content]), None)
}

fn read_inventory_document(
    engine: &Engine,
    target: &Target,
    path: String,
    dsh_context_key: Option<String>,
    codex_native: Option<bool>,
    dsh_native: Option<bool>,
) -> Result<SkillDocumentInfo, String> {
    if codex_native.unwrap_or(false) {
        if target.host != "local" {
            return Err("Native documents require a local target.".into());
        }
        let mut document = codex::read_document(Path::new(&path))?;
        document.version = declared_version(engine, &document.content)?;
        return Ok(document);
    }
    let context = dsh_context_key.as_deref();
    let inventory = if dsh_native.unwrap_or(false) {
        engine.inventory_context(target, context)?
    } else if let Some(inventory) =
        inventory_cache::standard_document(engine, target, context, &path)
    {
        inventory
    } else {
        engine.inventory_context(target, context)?
    };
    if dsh_native.unwrap_or(false) {
        let snapshot = inventory
            .dsh
            .as_ref()
            .ok_or("DSH discovery is unavailable. Refresh first.")?;
        return dsh::read_discovered_document(snapshot, &path);
    }
    let skill = inventory
        .skills
        .iter()
        .find(|skill| skill.path == path)
        .ok_or("Skill is no longer in this inventory. Refresh first.")?;
    let document = skill
        .pi_state
        .as_ref()
        .map(|state| PathBuf::from(&state.file))
        .or_else(|| {
            skill
                .dsh_state
                .as_ref()
                .map(|state| PathBuf::from(&state.file))
        })
        .unwrap_or_else(|| Path::new(&path).join("SKILL.md"));
    if fs::metadata(&document).map_err(|e| e.to_string())?.len() > 256 * 1024 {
        return Err("Skill document exceeds preview limits.".into());
    }
    let content = fs::read_to_string(document).map_err(|e| e.to_string())?;
    let version = declared_version(engine, &content)?;
    Ok(SkillDocumentInfo {
        plugin_version: skill
            .codex_state
            .as_ref()
            .and_then(|state| state.plugin_id.as_ref())
            .and_then(|id| {
                inventory
                    .codex
                    .as_ref()?
                    .plugins
                    .iter()
                    .find(|p| &p.id == id)?
                    .version
                    .clone()
            }),
        source_directory: local_source_directory(skill, &target.directory(&engine.home)?)
            .map(|path| path.to_string_lossy().into_owned()),
        revision: tree_digest(Path::new(&skill.path)).map(digest_hex),
        local_state: if skill.cli_managed {
            Some(update_safety::state(
                engine,
                target,
                &skill.name,
                &inventory,
            ))
        } else {
            None
        },
        content,
        version,
    })
}
// Resolve only filesystem origins recorded in the current inventory. Remote URLs must
// never become local paths, and missing sources remain non-clickable in the UI.
fn local_source_directory(skill: &Skill, directory: &Path) -> Option<PathBuf> {
    if !matches!(skill.source_type.as_deref(), Some("local" | "node_modules")) {
        return None;
    }
    [&skill.install_source, &skill.source_url, &skill.source]
        .into_iter()
        .flatten()
        .filter(|value| !value.contains("://") && !value.starts_with("git@"))
        .find_map(|value| {
            let path = Path::new(value);
            let path = if path.is_absolute() {
                path.to_path_buf()
            } else {
                directory.join(path)
            };
            path.is_dir().then(|| fs::canonicalize(path).ok()).flatten()
        })
}

#[tauri::command]
pub async fn upstream_source_directory(
    app: AppHandle,
    target: Target,
    path: String,
    dsh_context_key: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = Engine::from_app(&app)?;
        let directory = target.directory(&engine.home)?;
        let context = dsh_context_key.as_deref();
        let inventory = if let Some(inventory) =
            inventory_cache::standard_document(&engine, &target, context, &path)
        {
            inventory
        } else {
            engine.inventory_context(&target, context)?
        };
        let skill = inventory
            .skills
            .iter()
            .find(|skill| skill.path == path)
            .ok_or("Skill is no longer in this inventory. Refresh first.")?;
        Ok(local_source_directory(skill, &directory)
            .map(|path| path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDirectory {
    path: String,
    directory: String,
}

// Metadata only: never scan inventories or read file contents to show a path link.
fn local_directories(paths: Vec<String>) -> Vec<LocalDirectory> {
    paths
        .into_iter()
        .filter_map(|value| {
            let path = Path::new(&value);
            if !path.is_absolute() {
                return None;
            }
            let metadata = fs::metadata(path).ok()?;
            let directory = if metadata.is_dir() {
                path
            } else if metadata.is_file() {
                path.parent()?
            } else {
                return None;
            };
            Some(LocalDirectory {
                directory: directory.to_string_lossy().into_owned(),
                path: value,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn upstream_local_directories(paths: Vec<String>) -> Result<Vec<LocalDirectory>, String> {
    tauri::async_runtime::spawn_blocking(move || local_directories(paths))
        .await
        .map_err(|error| error.to_string())
}

fn link_warning(path: &Path) -> String {
    match fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            format!("Broken link: {}", path.display())
        }
        Err(_) => format!("Cannot inspect link: {}", path.display()),
        Ok(_) => format!("Link is not a directory: {}", path.display()),
    }
}

// Opening a user-selected local folder must not rediscover every Agent or
// contact plugin catalogs. Markdown-only skills open their containing folder.
fn directory_to_open(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("Choose an absolute local directory.".into());
    }
    let metadata = fs::metadata(path).map_err(|e| format!("Cannot read directory: {e}"))?;
    if metadata.is_dir() {
        return Ok(path.to_path_buf());
    }
    if metadata.is_file()
        && path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("md") || s.eq_ignore_ascii_case("markdown"))
    {
        return path
            .parent()
            .map(Path::to_path_buf)
            .ok_or("Skill parent directory unavailable.".into());
    }
    Err("The selected path is not a directory or Markdown skill.".into())
}

#[tauri::command]
pub async fn upstream_open_directory(
    app: AppHandle,
    target: Target,
    path: String,
    dsh_context_key: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_opener::OpenerExt;
        let engine = Engine::from_app(&app)?;
        target.directory(&engine.home)?;
        // Retain the command's existing optional argument for callers. Opening
        // a folder does not inspect or change DSH invocation state.
        let _ = dsh_context_key;
        let open_path = directory_to_open(Path::new(&path))?;
        app.opener()
            .open_path(open_path.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;

pub(crate) fn marketplace_skill_document(
    app: &AppHandle,
    source: &str,
    name: &str,
) -> Result<String, String> {
    provider::marketplace_document(app, source, name)
}
