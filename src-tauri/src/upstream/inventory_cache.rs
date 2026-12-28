//! An inventory can serve read-only views while every observed local input is unchanged.
//! Lifecycle writes independently rediscover current ownership and paths.
use super::*;
use std::{
    collections::VecDeque,
    ffi::OsString,
    sync::atomic::{AtomicU64, Ordering},
};

const CAPACITY: usize = 12;
static CACHE: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());
static MUTATION_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(PartialEq)]
struct Key {
    home: PathBuf,
    isolated: bool,
    resources: PathBuf,
    node: PathBuf,
    target: Target,
    context: Option<String>,
    environment: Vec<Option<OsString>>,
}

impl Key {
    fn new(engine: &Engine, target: &Target, context: Option<&str>) -> Self {
        let environment = if engine.isolated {
            Vec::new()
        } else {
            [
                "PATH",
                "XDG_CONFIG_HOME",
                "XDG_STATE_HOME",
                "CODEX_HOME",
                "CLAUDE_CONFIG_DIR",
                "VIBE_HOME",
                "HERMES_HOME",
                "HERMES_DATA_DIR_SUFFIX",
                "LOCALAPPDATA",
                "AUTOHAND_HOME",
                "GROK_HOME",
                "SARVAM_HOME",
                "REASONIX_HOME",
                "PI_CODING_AGENT_DIR",
                "DSH_HOME",
                "DSH_AGENTS_HOME",
                "DSH_BUNDLED_SKILL_DIR",
                "APPDATA",
                "FLATPAK_XDG_CONFIG_HOME",
            ]
            .into_iter()
            .map(std::env::var_os)
            .collect()
        };
        Self {
            home: engine.home.clone(),
            isolated: engine.isolated,
            resources: engine.resources.clone(),
            node: engine.node.clone(),
            target: target.clone(),
            context: context.map(str::to_owned),
            environment,
        }
    }
}

#[derive(PartialEq)]
pub(super) struct Stamp {
    length: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    kind: fs::FileType,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64, u32),
}

impl Stamp {
    fn from(metadata: fs::Metadata) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Some(Self {
            length: metadata.len(),
            modified: metadata.modified().ok()?,
            created: metadata.created().ok(),
            kind: metadata.file_type(),
            #[cfg(unix)]
            identity: (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
                metadata.mode(),
            ),
        })
    }

    pub(super) fn read(path: &Path) -> Option<Self> {
        Self::from(fs::metadata(path).ok()?)
    }
}

#[derive(Default)]
pub(super) struct Footprint {
    paths: BTreeMap<PathBuf, (Option<Stamp>, Option<Stamp>)>,
    incomplete: bool,
}

fn stamps(path: &Path) -> (Option<Stamp>, Option<Stamp>) {
    let stamp = fs::symlink_metadata(path).ok().and_then(Stamp::from);
    let target = stamp
        .as_ref()
        .filter(|value| value.kind.is_symlink())
        .and_then(|_| Stamp::read(path));
    (stamp, target)
}

impl Footprint {
    pub(super) fn include(&mut self, path: PathBuf) {
        self.paths
            .entry(path)
            .or_insert_with_key(|path| stamps(path));
    }

    fn current(&self) -> bool {
        !self.incomplete
            && self
                .paths
                .iter()
                .all(|(path, observed)| stamps(path) == *observed)
    }

    pub(super) fn merge(&mut self, other: Self) {
        self.paths.extend(other.paths);
        self.incomplete |= other.incomplete;
    }

    pub(super) fn include_tree(&mut self, path: PathBuf) {
        fn visit(footprint: &mut Footprint, path: PathBuf) -> Option<()> {
            if footprint.paths.len() >= 6000 {
                return None;
            }
            footprint.include(path.clone());
            let metadata = fs::symlink_metadata(&path).ok()?;
            if metadata.is_symlink() {
                return None;
            }
            if metadata.is_dir() {
                for entry in fs::read_dir(path).ok()? {
                    let entry = entry.ok()?;
                    if !matches!(entry.file_name().to_str(), Some(".git" | "node_modules")) {
                        visit(footprint, entry.path())?;
                    }
                }
            }
            Some(())
        }
        if !self.incomplete && visit(self, path).is_none() {
            self.incomplete = true;
        }
    }
}

struct Entry {
    key: Key,
    footprint: Footprint,
    inventory: Inventory,
    complete: bool,
}

pub(super) fn read(
    engine: &Engine,
    target: &Target,
    context: Option<&str>,
    fresh: bool,
) -> Result<Inventory, String> {
    let key = Key::new(engine, target, context);
    let generation = MUTATION_GENERATION.load(Ordering::Acquire);
    if !fresh && generation % 2 == 0 {
        if let Ok(mut cache) = CACHE.lock() {
            if let Some(index) = cache.iter().position(|entry| entry.key == key) {
                if let Some(entry) = cache.remove(index).filter(|entry| {
                    entry.complete
                        && entry.footprint.current()
                        && generation == MUTATION_GENERATION.load(Ordering::Acquire)
                }) {
                    let inventory = entry.inventory.clone();
                    cache.push_front(entry);
                    return Ok(inventory);
                }
            }
        }
    }
    let mut footprint = Footprint::default();
    let inventory = engine.inventory_observed(target, context, Some(&mut footprint))?;
    // Native settings may introduce arbitrary roots or runtime state external to the
    // local inventory. Fall back to live observation when those dependencies are active.
    let directory = target.directory(&engine.home)?;
    let specialized = [
        engine.hermes_home().join("config.yaml"),
        engine.hermes_home().join("skills"),
        engine.env_home("PI_CODING_AGENT_DIR", ".pi/agent"),
        engine.env_home("DSH_HOME", ".dsh"),
        directory.join(".pi"),
        directory.join(".dsh"),
        directory.join(".hermes"),
        engine.home.join(".skills-space/local-sync.json"),
    ];
    for path in &specialized {
        footprint.include(path.clone());
    }
    let complete = specialized.iter().all(|path| !path.exists())
        && [
            ".vscode",
            ".vscode-insiders",
            ".cursor",
            ".windsurf",
            ".antigravity",
        ]
        .iter()
        .all(|folder| !engine.home.join(folder).join("extensions").exists())
        && inventory
            .codex
            .as_ref()
            .is_none_or(|snapshot| snapshot.binary.is_empty());
    let cacheable = footprint.paths.len() <= 6000 && footprint.current();
    if let Ok(mut cache) = CACHE.lock() {
        cache.retain(|entry| entry.key != key);
        if cacheable
            && generation % 2 == 0
            && generation == MUTATION_GENERATION.load(Ordering::Acquire)
        {
            cache.push_front(Entry {
                key,
                footprint,
                inventory: inventory.clone(),
                complete,
            });
            cache.truncate(CAPACITY);
        }
    }
    Ok(inventory)
}

// Ordinary original-CLI documents are already located by the preceding inventory.
// Native paths and links with unresolved ownership keep their live observation path.
pub(super) fn standard_document(
    engine: &Engine,
    target: &Target,
    context: Option<&str>,
    path: &str,
) -> Option<Inventory> {
    let key = Key::new(engine, target, context);
    let generation = MUTATION_GENERATION.load(Ordering::Acquire);
    if generation % 2 != 0 {
        return None;
    }
    let cache = CACHE.lock().ok()?;
    let entry = cache.iter().find(|entry| entry.key == key)?;
    let skill = entry
        .inventory
        .skills
        .iter()
        .find(|skill| skill.path == path)?;
    if !skill.cli_managed
        || skill.pi_state.is_some()
        || skill.dsh_state.is_some()
        || skill.codex_state.is_some()
        || skill.hermes_state.is_some()
        || !entry.footprint.current()
        || generation != MUTATION_GENERATION.load(Ordering::Acquire)
        || dunce::canonicalize(&skill.path).ok()?.as_os_str() != Path::new(path).as_os_str()
    {
        return None;
    }
    Some(entry.inventory.clone())
}

pub(super) fn mutation_started() {
    MUTATION_GENERATION.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut cache) = CACHE.lock() {
        cache.clear();
    }
}

pub(super) fn mutation_finished() {
    MUTATION_GENERATION.fetch_add(1, Ordering::Release);
}
