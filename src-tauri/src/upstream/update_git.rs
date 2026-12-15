// A check can lend its private object store to the subsequent confirmed update.
// Never use the cached result as authority for the current remote or local state.
use super::*;

#[derive(Default)]
pub(super) struct Prepared {
    pub(super) unchanged: BTreeMap<String, SourceSnapshot>,
    stores: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Index {
    commit: String,
    unchanged: Vec<String>,
    folders: Vec<String>,
}

pub(super) fn revision(location: &GitSource) -> &'static str {
    if location.reference.as_deref().is_some_and(is_commit) {
        "FETCH_HEAD"
    } else {
        "HEAD"
    }
}

fn session_key(engine: &Engine, target: &Target, key: &str) -> String {
    document_diff::revision(&serde_json::to_vec(&(&engine.home, target, key)).unwrap())
}

pub(super) fn retain(engine: &Engine, target: &Target, cache: SourceCache) {
    for (key, value) in cache.checkouts {
        if let Ok(checkout) = value {
            inspection_session::save_update(engine, session_key(engine, target, &key), checkout);
        }
    }
}

pub(super) fn prepare<'a>(
    engine: &Engine,
    target: &Target,
    lock: &serde_json::Value,
    names: impl Iterator<Item = &'a String>,
    checking: Option<&Inventory>,
    cache: &mut SourceCache,
) {
    let mut groups = BTreeMap::new();
    for name in names {
        let entry = &lock["skills"][name];
        let Ok(location) = source_location(engine, entry, cache) else {
            continue;
        };
        let key = serde_json::to_string(&(&location.url, &location.reference)).unwrap();
        let (_, group) = groups.entry(key).or_insert_with(|| (location, Vec::new()));
        group.push(name);
    }
    let mut inspect = Vec::new();
    for (key, (location, names)) in groups {
        let states = checking.map(|inventory| {
            update_safety::states(engine, target, names.iter().map(|s| s.as_str()), inventory)
        });
        let requests: Vec<_> = names.iter().map(|&name| {
            let entry = &lock["skills"][name];
            let recorded = entry[revision_key(target, entry)].as_str().filter(|_| {
                states.as_ref().is_some_and(|states| states[name] != "unverified")
            });
            let hash = recorded.filter(|value| target.scope == "global"
                && entry["sourceType"] == "github" && is_commit(value));
            let installed = recorded.filter(|value| value.len() == 64
                && value.bytes().all(|b| b.is_ascii_hexdigit())).and(entry["commit"].as_str());
            serde_json::json!({"name":name, "path":entry["skillPath"], "hash":hash, "installedCommit":installed})
        }).collect();
        let checkout = (|| -> Result<TemporaryDirectory, String> {
            let previous = checking
                .is_none()
                .then(|| {
                    inspection_session::take_update(engine, &session_key(engine, target, &key))
                })
                .flatten();
            let temp = if let Some(temp) = previous {
                inspection_session::refresh(engine, &temp.0.join("repo"), &location)?;
                temp
            } else {
                clone_index(engine, &location)?
            };
            let root = temp.0.join("repo");
            let output = run_git_transfer(
                engine
                    .command(&engine.node, &engine.home)
                    .arg(engine.resources.join("prepare-skill-tree.mjs"))
                    .arg(&root)
                    .arg(revision(&location))
                    .arg(serde_json::to_string(&requests).unwrap()),
                None,
            )?;
            if !output.success {
                return Err(format!(
                    "Cannot prepare update directories: {}",
                    output.stderr
                ));
            }
            let index: Index = serde_json::from_str(&output.stdout).map_err(|e| e.to_string())?;
            cache.commits.insert(root.clone(), index.commit.clone());
            for name in index.unchanged {
                let entry = &lock["skills"][&name];
                let recorded = entry[revision_key(target, entry)]
                    .as_str()
                    .ok_or("Missing recorded revision.")?;
                cache.updates.unchanged.insert(
                    name.clone(),
                    SourceSnapshot {
                        commit: Some(index.commit.clone()),
                        internal: false,
                        signature: None,
                        hashes: vec![recorded.to_owned()],
                    },
                );
            }
            if checking.is_none() && !index.folders.is_empty() {
                cache.updates.stores.push(serde_json::json!({
                    "root":root, "url":location.url, "ref":location.reference,
                    "commit":index.commit, "folders":index.folders
                }));
            }
            Ok(temp)
        })();
        cache.checkouts.insert(key, checkout);
        inspect.extend(
            names
                .into_iter()
                .filter(|name| !cache.updates.unchanged.contains_key(*name)),
        );
    }
    prefetch_source_documents(
        engine,
        inspect.into_iter().map(|name| &lock["skills"][name]),
        cache,
    );
}

impl Prepared {
    pub(super) fn configure(&self, engine: &Engine, command: &mut Command) {
        if cfg!(unix) && !self.stores.is_empty() {
            if let Ok(module) =
                reqwest::Url::from_file_path(engine.resources.join("update-git.mjs"))
            {
                command.arg("--import").arg(module.as_str()).env(
                    "SKILLS_SPACE_UPDATE_GIT",
                    serde_json::to_string(&self.stores).unwrap(),
                );
            }
        }
    }
}
