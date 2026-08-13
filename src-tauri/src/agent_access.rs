use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolStatus {
    name: String,
    bundled_path: Option<String>,
    install_path: String,
    state: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccessStatus {
    desktop_available: bool,
    version: String,
    bin_dir: String,
    cli: AgentToolStatus,
    mcp: AgentToolStatus,
}

#[tauri::command]
pub fn get_agent_access_status() -> Result<AgentAccessStatus, String> {
    build_status()
}

#[tauri::command]
pub fn install_agent_access() -> Result<AgentAccessStatus, String> {
    #[cfg(not(target_os = "macos"))]
    {
        return Err("Command-link installation is currently available only on macOS.".into());
    }

    #[cfg(target_os = "macos")]
    {
        let bin_dir = user_bin_dir()?;
        let tools = resolve_bundled_tools()?;
        fs::create_dir_all(&bin_dir)
            .map_err(|error| format!("Could not create {}: {error}", bin_dir.display()))?;

        for (name, bundled_path) in &tools {
            preflight_link(&bin_dir.join(name), bundled_path, name)?;
        }
        for (name, bundled_path) in &tools {
            install_link(&bin_dir.join(name), bundled_path, name)?;
        }
        build_status()
    }
}

fn build_status() -> Result<AgentAccessStatus, String> {
    let bin_dir = user_bin_dir()?;
    let bundled = resolve_bundled_tools();
    let (desktop_available, cli_path, mcp_path) = match bundled {
        Ok(tools) => (
            true,
            tools
                .iter()
                .find(|(name, _)| name == "onyx")
                .map(|(_, path)| path.clone()),
            tools
                .iter()
                .find(|(name, _)| name == "onyx-mcp")
                .map(|(_, path)| path.clone()),
        ),
        Err(_) => (false, None, None),
    };

    Ok(AgentAccessStatus {
        desktop_available,
        version: env!("CARGO_PKG_VERSION").to_string(),
        bin_dir: display_path(&bin_dir),
        cli: tool_status("onyx", cli_path.as_deref(), &bin_dir.join("onyx")),
        mcp: tool_status("onyx-mcp", mcp_path.as_deref(), &bin_dir.join("onyx-mcp")),
    })
}

fn tool_status(name: &str, bundled_path: Option<&Path>, install_path: &Path) -> AgentToolStatus {
    let (state, message) = match bundled_path {
        None => (
            "unavailable",
            "The bundled executable is unavailable in this runtime.".to_string(),
        ),
        Some(bundled) => classify_link(install_path, bundled, name),
    };
    AgentToolStatus {
        name: name.to_string(),
        bundled_path: bundled_path.map(display_path),
        install_path: display_path(install_path),
        state: state.to_string(),
        message,
    }
}

fn classify_link(install_path: &Path, bundled_path: &Path, name: &str) -> (&'static str, String) {
    let metadata = match fs::symlink_metadata(install_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return ("bundled", "Bundled and ready to install.".to_string())
        }
        Err(error) => {
            return (
                "unavailable",
                format!("Could not inspect command link: {error}"),
            )
        }
    };
    if !metadata.file_type().is_symlink() {
        return (
            "conflict",
            "A non-link file already exists at the command path.".to_string(),
        );
    }
    let target = match fs::read_link(install_path) {
        Ok(target) if target.is_absolute() => target,
        Ok(target) => install_path
            .parent()
            .unwrap_or_else(|| Path::new("/"))
            .join(target),
        Err(error) => {
            return (
                "unavailable",
                format!("Could not read command link: {error}"),
            )
        }
    };
    if paths_match(&target, bundled_path) {
        return (
            "installed",
            "Installed command points to this application.".to_string(),
        );
    }
    if is_managed_bundle_target(&target, name) {
        return (
            "stale",
            "Command points to another Onyx Writer application bundle.".to_string(),
        );
    }
    (
        "conflict",
        "Command link is not managed by Onyx Writer.".to_string(),
    )
}

fn paths_match(left: &Path, right: &Path) -> bool {
    match (fs::canonicalize(left), fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

fn preflight_link(install_path: &Path, bundled_path: &Path, name: &str) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(install_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Could not inspect {}: {error}",
                install_path.display()
            ))
        }
    };
    if !metadata.file_type().is_symlink() {
        return Err(format!(
            "Refusing to overwrite non-link file {}.",
            install_path.display()
        ));
    }
    let raw_target = fs::read_link(install_path)
        .map_err(|error| format!("Could not read {}: {error}", install_path.display()))?;
    let target = if raw_target.is_absolute() {
        raw_target
    } else {
        install_path
            .parent()
            .unwrap_or_else(|| Path::new("/"))
            .join(raw_target)
    };
    if paths_match(&target, bundled_path) || is_managed_bundle_target(&target, name) {
        return Ok(());
    }
    Err(format!(
        "Refusing to overwrite unrelated command link {}.",
        install_path.display()
    ))
}

#[cfg(target_os = "macos")]
fn install_link(install_path: &Path, bundled_path: &Path, name: &str) -> Result<(), String> {
    use std::os::unix::fs::symlink;

    if classify_link(install_path, bundled_path, name).0 == "installed" {
        return Ok(());
    }
    let parent = install_path
        .parent()
        .ok_or_else(|| "Command path has no parent directory.".to_string())?;
    let temporary = parent.join(format!(".{name}.onyxwriter-{}.tmp", std::process::id()));
    if fs::symlink_metadata(&temporary).is_ok() {
        return Err(format!(
            "Temporary link already exists at {}.",
            temporary.display()
        ));
    }
    symlink(bundled_path, &temporary)
        .map_err(|error| format!("Could not create temporary command link: {error}"))?;
    if let Err(error) = fs::rename(&temporary, install_path) {
        let _ = fs::remove_file(&temporary);
        return Err(format!(
            "Could not install {}: {error}",
            install_path.display()
        ));
    }
    Ok(())
}

fn user_bin_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or_else(|| {
        "HOME is unavailable; cannot resolve the user command directory.".to_string()
    })?;
    if !home.is_absolute() {
        return Err("HOME must be an absolute path.".into());
    }
    Ok(home.join(".local").join("bin"))
}

#[cfg(target_os = "macos")]
fn resolve_bundled_tools() -> Result<Vec<(String, PathBuf)>, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not resolve the running application: {error}"))?;
    let executable = fs::canonicalize(&executable)
        .map_err(|error| format!("Could not canonicalize the running application: {error}"))?;
    let macos_dir = executable
        .parent()
        .ok_or_else(|| "The running executable has no bundle directory.".to_string())?;
    if !is_macos_bundle_directory(macos_dir) {
        return Err(
            "Agent tools can only be installed from a packaged Onyx Writer.app bundle.".into(),
        );
    }

    ["onyx", "onyx-mcp"]
        .into_iter()
        .map(|name| {
            let candidate = macos_dir.join(name);
            let canonical = fs::canonicalize(&candidate)
                .map_err(|error| format!("Bundled {name} is unavailable: {error}"))?;
            if canonical.parent() != Some(macos_dir) || !canonical.is_file() {
                return Err(format!(
                    "Bundled {name} escaped the application executable directory."
                ));
            }
            Ok((name.to_string(), canonical))
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
fn resolve_bundled_tools() -> Result<Vec<(String, PathBuf)>, String> {
    Err("Command-link installation is currently available only on macOS.".into())
}

fn is_macos_bundle_directory(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()) == Some("MacOS")
        && path
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            == Some("Contents")
        && path
            .parent()
            .and_then(Path::parent)
            .and_then(Path::extension)
            .and_then(|name| name.to_str())
            == Some("app")
}

fn is_managed_bundle_target(path: &Path, name: &str) -> bool {
    path.file_name().and_then(|value| value.to_str()) == Some(name)
        && path.parent().is_some_and(is_macos_bundle_directory)
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use std::os::unix::fs::symlink;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn accepts_only_macos_application_executable_directories() {
        assert!(is_macos_bundle_directory(Path::new(
            "/Applications/Onyx Writer.app/Contents/MacOS"
        )));
        assert!(!is_macos_bundle_directory(Path::new(
            "/tmp/Onyx Writer.app/Contents/Resources"
        )));
        assert!(!is_macos_bundle_directory(Path::new("/tmp/release")));
    }

    #[test]
    fn recognizes_only_expected_managed_link_targets() {
        assert!(is_managed_bundle_target(
            Path::new("/Applications/Onyx Writer.app/Contents/MacOS/onyx"),
            "onyx"
        ));
        assert!(!is_managed_bundle_target(
            Path::new("/tmp/Onyx Writer.app/Contents/MacOS/onyx"),
            "onyx-mcp"
        ));
        assert!(!is_managed_bundle_target(
            Path::new("/usr/local/bin/onyx"),
            "onyx"
        ));
    }

    #[test]
    fn user_bin_directory_stays_under_home() {
        let bin_dir = user_bin_dir().expect("HOME should exist in tests");
        assert!(bin_dir.is_absolute());
        assert!(bin_dir.ends_with(Path::new(".local/bin")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn installs_and_repairs_only_managed_command_links() {
        let root = temp_path("install");
        let bin_dir = root.join("home/.local/bin");
        let old_target = root.join("Old Onyx Writer.app/Contents/MacOS/onyx");
        let new_target = root.join("Onyx Writer.app/Contents/MacOS/onyx");
        fs::create_dir_all(&bin_dir).expect("create bin directory");
        fs::create_dir_all(old_target.parent().expect("old parent")).expect("create old bundle");
        fs::create_dir_all(new_target.parent().expect("new parent")).expect("create new bundle");
        fs::write(&old_target, "old").expect("write old executable");
        fs::write(&new_target, "new").expect("write new executable");
        let install_path = bin_dir.join("onyx");

        symlink(&old_target, &install_path).expect("create stale managed link");
        preflight_link(&install_path, &new_target, "onyx")
            .expect("managed link should be repairable");
        install_link(&install_path, &new_target, "onyx").expect("repair managed link");

        assert_eq!(
            fs::read_link(&install_path).expect("read repaired link"),
            new_target
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn refuses_and_preserves_unrelated_command_targets() {
        let root = temp_path("refusal");
        let bin_dir = root.join("home/.local/bin");
        let bundled = root.join("Onyx Writer.app/Contents/MacOS/onyx");
        let unrelated = root.join("other-tool");
        fs::create_dir_all(&bin_dir).expect("create bin directory");
        fs::create_dir_all(bundled.parent().expect("bundle parent")).expect("create bundle");
        fs::write(&bundled, "new").expect("write bundled executable");
        fs::write(&unrelated, "keep").expect("write unrelated executable");
        let install_path = bin_dir.join("onyx");
        symlink(&unrelated, &install_path).expect("create unrelated link");

        let error = preflight_link(&install_path, &bundled, "onyx")
            .expect_err("unrelated link must be refused");

        assert!(error.contains("Refusing to overwrite unrelated command link"));
        assert_eq!(
            fs::read_link(&install_path).expect("read preserved link"),
            unrelated
        );
        let _ = fs::remove_dir_all(root);
    }

    fn temp_path(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        std::env::temp_dir().join(format!("onyx-agent-access-{label}-{stamp}"))
    }
}
