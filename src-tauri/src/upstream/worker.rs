//! Warm, read-only helpers. A process never crosses a HOME or isolation boundary.
use super::*;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    process::Child,
    sync::{mpsc, Arc, LazyLock},
};

const LIMIT: usize = 2 * 1024 * 1024;
const IDLE: Duration = Duration::from_secs(55);
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Hash, PartialEq, Eq)]
struct Key {
    executable: PathBuf,
    node: PathBuf,
    resources: PathBuf,
    home: PathBuf,
    isolated: bool,
    dsh: bool,
}

type Slot = Arc<Mutex<Option<Worker>>>;
static POOL: LazyLock<Mutex<HashMap<Key, Slot>>> = LazyLock::new(Default::default);

struct Worker {
    child: Child,
    requests: mpsc::SyncSender<Vec<u8>>,
    responses: mpsc::Receiver<Vec<u8>>,
    used: Instant,
}

impl Worker {
    fn start(mut command: Command, resources: &Path) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command
            .arg(resources.join("helper-worker.mjs"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let mut input = child.stdin.take().ok_or("Helper input unavailable.")?;
        let mut output = BufReader::new(child.stdout.take().ok_or("Helper output unavailable.")?);
        let (requests, incoming) = mpsc::sync_channel::<Vec<u8>>(1);
        let (outgoing, responses) = mpsc::sync_channel(1);
        thread::spawn(move || {
            while let Ok(bytes) = incoming.recv() {
                if input.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || loop {
            let mut line = Vec::new();
            match (&mut output)
                .take(LIMIT as u64)
                .read_until(b'\n', &mut line)
            {
                Ok(n) if n > 0 && line.last() == Some(&b'\n') => {
                    if outgoing.send(line).is_err() {
                        break;
                    }
                }
                _ => break,
            }
        });
        Ok(Self {
            child,
            requests,
            responses,
            used: Instant::now(),
        })
    }

    fn live(&mut self) -> bool {
        self.used.elapsed() < IDLE && matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            terminate_process(&mut self.child);
        }
    }
}

pub(super) fn call<T: DeserializeOwned>(
    engine: &Engine,
    method: &str,
    args: Value,
    command: Option<Command>,
) -> Result<T, String> {
    let dsh = command.is_some();
    let command = command.unwrap_or_else(|| engine.command(&engine.node, &engine.home));
    let key = Key {
        executable: command.get_program().into(),
        node: engine.node.clone(),
        resources: engine.resources.clone(),
        home: engine.home.clone(),
        isolated: engine.isolated,
        dsh,
    };
    let mut bytes = serde_json::to_vec(&serde_json::json!({ "method": method, "args": args }))
        .map_err(|error| error.to_string())?;
    if bytes.len() >= LIMIT {
        return Err("Inspection input exceeds limits.".into());
    }
    bytes.push(b'\n');
    let slot = {
        let mut pool = POOL.lock().map_err(|_| "Helper pool unavailable.")?;
        pool.retain(|_, slot| {
            Arc::strong_count(slot) > 1
                || slot
                    .try_lock()
                    .is_ok_and(|mut worker| worker.as_mut().is_some_and(Worker::live))
        });
        pool.entry(key).or_default().clone()
    };
    let mut slot = slot.lock().map_err(|_| "Helper unavailable.")?;
    if !slot.as_mut().is_some_and(Worker::live) {
        *slot = Some(Worker::start(command, &engine.resources)?);
    }
    let worker = slot.as_mut().ok_or("Helper unavailable.")?;
    let response = worker
        .requests
        .send(bytes)
        .map_err(|_| "Inspection helper stopped.")
        .and_then(|_| {
            worker
                .responses
                .recv_timeout(TIMEOUT)
                .map_err(|error| match error {
                    mpsc::RecvTimeoutError::Timeout => "Inspection helper timed out.",
                    mpsc::RecvTimeoutError::Disconnected => "Inspection helper stopped.",
                })
        });
    worker.used = Instant::now();
    let mut response: Value = match response {
        Ok(line) => serde_json::from_slice(&line).map_err(|error| error.to_string())?,
        Err(error) => {
            *slot = None;
            return Err(error.into());
        }
    };
    if let Some(error) = response["error"].as_str() {
        return Err(error.to_owned());
    }
    serde_json::from_value(response["result"].take()).map_err(|error| error.to_string())
}

pub(crate) fn cleanup() {
    if let Ok(mut pool) = POOL.lock() {
        pool.clear();
    }
}
