use serde::Serialize;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{ipc::Channel, AppHandle};
use tauri_plugin_updater::UpdaterExt;

const RELEASES: &str = "https://github.com/arch3rPro/Skills-Space/releases";
static INSTALLED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn application_can_update(app: AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return false;
    }
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

#[derive(Serialize)]
pub struct Progress {
    stage: &'static str,
    received: u64,
    total: Option<u64>,
}

fn validate(version: &str, expected: &str, url: &str) -> Result<(), String> {
    let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "macos-arm64.app.tar.gz",
        ("macos", "x86_64") => "macos-x64.app.tar.gz",
        ("windows", "x86_64") => "windows-x64.exe",
        ("linux", "x86_64") => "linux-x64.AppImage",
        _ => return Err("Unsupported platform".into()),
    };
    if version != expected
        || url != format!("{RELEASES}/download/v{version}/Skills-Space_{version}_{platform}")
    {
        return Err("Release changed. Check for updates again.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn application_install_update(
    app: AppHandle,
    expected: String,
    progress: Channel<Progress>,
) -> Result<(), String> {
    if !application_can_update(app.clone()) || INSTALLED.load(Ordering::Acquire) {
        return Err("Update unavailable".into());
    }
    let updater = app
        .updater_builder()
        .endpoints(vec![format!("{RELEASES}/latest/download/latest.json")
            .parse()
            .map_err(|_| "Invalid endpoint")?])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("No newer version")?;
    validate(&update.version, &expected, update.download_url.as_str())?;
    update.timeout = Some(Duration::from_secs(600));
    let mut received = 0;
    let mut last = 0;
    let bytes = update
        .download(
            |size, total| {
                received += size as u64;
                if last == 0 || received - last >= 262144 || Some(received) == total {
                    last = received;
                    let _ = progress.send(Progress {
                        stage: "download",
                        received,
                        total,
                    });
                }
            },
            || {
                let _ = progress.send(Progress {
                    stage: "verify",
                    received: 0,
                    total: None,
                });
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        super::upstream::install_update(|| {
            if INSTALLED.load(Ordering::Acquire) {
                return Err("Restart required".to_string());
            }
            progress
                .send(Progress {
                    stage: "install",
                    received: 0,
                    total: None,
                })
                .map_err(|e| e.to_string())?;
            update.install(bytes).map_err(|e| e.to_string())?;
            INSTALLED.store(true, Ordering::Release);
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn application_restart(app: AppHandle) -> Result<(), String> {
    if !INSTALLED.load(Ordering::Acquire) {
        return Err("No installed update".into());
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn update_rejects_changed_release_and_external_package() {
        let ext = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => "macos-arm64.app.tar.gz",
            ("macos", "x86_64") => "macos-x64.app.tar.gz",
            ("linux", "x86_64") => "linux-x64.AppImage",
            ("windows", "x86_64") => "windows-x64.exe",
            _ => return,
        };
        let url = format!("{RELEASES}/download/v1.2.3/Skills-Space_1.2.3_{ext}");
        assert!(validate("1.2.3", "1.2.3", &url).is_ok());
        assert!(validate("1.2.3", "1.2.2", &url).is_err());
        assert!(validate("1.2.3", "1.2.3", &url.replace("github.com", "example.com")).is_err());
    }
}
