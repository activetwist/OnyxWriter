use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

#[tauri::command]
pub fn plan_okf_migration(
    root: String,
    timestamp_mode: String,
    actor: Option<String>,
    planned_at: Option<String>,
    per_document: Option<Value>,
) -> Result<Value, String> {
    let cli = resolve_migration_cli()?;
    let mut args = vec![
        "migrate".to_string(),
        "plan".to_string(),
        "--root".to_string(),
        root,
        "--timestamp-mode".to_string(),
        timestamp_mode,
        "--json".to_string(),
    ];
    push_optional(&mut args, "--actor", actor);
    push_optional(&mut args, "--planned-at", planned_at);
    if let Some(overrides) = per_document {
        args.push("--per-document-json".into());
        args.push(overrides.to_string());
    }
    run_json(&cli, &args)
}

#[tauri::command]
pub fn apply_okf_migration(
    root: String,
    plan: Value,
    confirm_plan_hash: String,
    recovery_directory: Option<String>,
) -> Result<Value, String> {
    let cli = resolve_migration_cli()?;
    let plan_file = temporary_plan_path();
    fs::write(
        &plan_file,
        serde_json::to_vec_pretty(&plan)
            .map_err(|error| format!("serialize migration plan failed: {error}"))?,
    )
    .map_err(|error| format!("write temporary migration plan failed: {error}"))?;
    let mut args = vec![
        "migrate".to_string(),
        "apply".to_string(),
        "--root".to_string(),
        root,
        "--plan-file".to_string(),
        plan_file.to_string_lossy().to_string(),
        "--confirm".to_string(),
        "--confirm-plan-hash".to_string(),
        confirm_plan_hash,
        "--json".to_string(),
    ];
    push_optional(&mut args, "--recovery-dir", recovery_directory);
    let result = run_json(&cli, &args);
    let _ = fs::remove_file(&plan_file);
    result
}

#[tauri::command]
pub fn restore_okf_migration(recovery_directory: String, target: String) -> Result<Value, String> {
    let cli = resolve_migration_cli()?;
    run_json(
        &cli,
        &[
            "migrate".into(),
            "restore".into(),
            "--recovery-dir".into(),
            recovery_directory,
            "--target".into(),
            target,
            "--confirm".into(),
            "--json".into(),
        ],
    )
}

fn run_json(cli: &Path, args: &[String]) -> Result<Value, String> {
    let output = Command::new(cli)
        .args(args)
        .output()
        .map_err(|error| format!("launch bundled migration CLI failed: {error}"))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if message.is_empty() {
            format!("migration CLI exited with {}", output.status)
        } else {
            message
        });
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("decode migration CLI response failed: {error}"))
}

fn resolve_migration_cli() -> Result<PathBuf, String> {
    let current = std::env::current_exe()
        .map_err(|error| format!("resolve running application failed: {error}"))?;
    if let Some(parent) = current.parent() {
        let bundled = parent.join(executable_name("onyx"));
        if bundled.is_file() {
            return fs::canonicalize(bundled)
                .map_err(|error| format!("resolve bundled migration CLI failed: {error}"));
        }
    }

    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(development_sidecar_name());
    if development.is_file() {
        return fs::canonicalize(development)
            .map_err(|error| format!("resolve development migration CLI failed: {error}"));
    }
    Err("The bundled onyx migration CLI is unavailable in this runtime.".into())
}

fn push_optional(args: &mut Vec<String>, flag: &str, value: Option<String>) {
    if let Some(value) = value.filter(|value| !value.is_empty()) {
        args.push(flag.into());
        args.push(value);
    }
}

fn temporary_plan_path() -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!(
        "onyxwriter-okf-migration-plan-{}-{stamp}.json",
        std::process::id()
    ))
}

fn executable_name(name: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{name}.exe")
    } else {
        name.into()
    }
}

fn development_sidecar_name() -> String {
    let triple = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "aarch64-apple-darwin"
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        "x86_64-unknown-linux-gnu"
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "x86_64-pc-windows-msvc"
    } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
        "aarch64-pc-windows-msvc"
    } else {
        "unsupported"
    };
    executable_name(&format!("onyx-{triple}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_sidecar_uses_the_contracted_target_name() {
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        assert_eq!(development_sidecar_name(), "onyx-aarch64-apple-darwin");
    }

    #[test]
    fn temporary_plan_is_narrowly_scoped_to_the_system_temp_directory() {
        let path = temporary_plan_path();
        assert!(path.starts_with(std::env::temp_dir()));
        assert!(path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("onyxwriter-okf-migration-plan-"));
    }
}
