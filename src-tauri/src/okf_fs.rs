use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    process::Command,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    name: String,
    path: String,
    kind: String,
    file_type: Option<String>,
    reserved: bool,
    children: Vec<WorkspaceEntry>,
}

#[derive(Serialize)]
pub struct WorkspaceFolderInspection {
    path: String,
    name: String,
    entries: Vec<String>,
    project_markers: Vec<String>,
    okf_markers: Vec<String>,
    has_markdown: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAsset {
    mime_type: String,
    data: Vec<u8>,
}

/// Rust source of truth for the OKF version Onyx Writer authors into new bundles.
pub const OKF_AUTHOR_VERSION: &str = "0.3";

const IGNORED_WORKSPACE_NAMES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "dist",
    "build",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    "coverage",
    "vendor",
];

const PROJECT_ROOT_MARKERS: &[&str] = &[
    ".git",
    "package.json",
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "Cargo.toml",
    "pyproject.toml",
    "composer.json",
    "go.mod",
    "Gemfile",
    "Makefile",
];

const OKF_ROOT_MARKERS: &[&str] = &["index.md", "log.md"];

fn is_ignored_workspace_name(name: &str) -> bool {
    IGNORED_WORKSPACE_NAMES
        .iter()
        .any(|ignored| ignored == &name)
}

fn clean_relative_path(path: &str) -> Result<PathBuf, String> {
    let rel = Path::new(path);
    if rel.is_absolute() {
        return Err("path must be bundle-relative".into());
    }
    let mut out = PathBuf::new();
    for component in rel.components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return Err("path traversal is not allowed".into()),
        }
    }
    Ok(out)
}

fn resolve_under_root(root: &str, relative_path: &str) -> Result<PathBuf, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("workspace root must be a directory".into());
    }
    let rel = clean_relative_path(relative_path)?;
    let joined = root_path.join(rel);
    if let Some(parent) = joined.parent() {
        let canonical_parent = if parent.exists() {
            fs::canonicalize(parent).map_err(|e| format!("invalid parent: {e}"))?
        } else {
            let mut current = parent;
            while !current.exists() {
                current = current
                    .parent()
                    .ok_or_else(|| "invalid parent path".to_string())?;
            }
            fs::canonicalize(current).map_err(|e| format!("invalid parent: {e}"))?
        };
        if !canonical_parent.starts_with(&root_path) {
            return Err("path escapes workspace".into());
        }
    }
    Ok(joined)
}

fn rel_string(root: &Path, path: &Path) -> Result<String, String> {
    let rel = path
        .strip_prefix(root)
        .map_err(|_| "entry escapes workspace".to_string())?;
    Ok(rel.to_string_lossy().replace('\\', "/"))
}

fn build_entry(root: &Path, path: &Path) -> Result<Option<WorkspaceEntry>, String> {
    let name = path
        .file_name()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| {
            root.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string()
        });
    let metadata = fs::metadata(path).map_err(|e| format!("metadata failed: {e}"))?;
    if metadata.is_dir() {
        if path != root {
            if let Some(name) = path.file_name().and_then(|value| value.to_str()) {
                if is_ignored_workspace_name(name) {
                    return Ok(None);
                }
            }
        }
        let mut children = Vec::new();
        let mut entries = fs::read_dir(path)
            .map_err(|e| format!("read_dir failed: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("read_dir failed: {e}"))?;
        entries.sort_by_key(|e| e.path());
        for entry in entries {
            if let Some(child) = build_entry(root, &entry.path())? {
                children.push(child);
            }
        }
        Ok(Some(WorkspaceEntry {
            name,
            path: rel_string(root, path)?,
            kind: "folder".into(),
            file_type: None,
            reserved: false,
            children,
        }))
    } else if path.extension().and_then(|v| v.to_str()) == Some("md") {
        let reserved = matches!(name.as_str(), "index.md" | "log.md");
        Ok(Some(WorkspaceEntry {
            name,
            path: rel_string(root, path)?,
            kind: "file".into(),
            file_type: Some("markdown".into()),
            reserved,
            children: Vec::new(),
        }))
    } else if is_supported_image(path) {
        Ok(Some(WorkspaceEntry {
            name,
            path: rel_string(root, path)?,
            kind: "file".into(),
            file_type: Some("image".into()),
            reserved: false,
            children: Vec::new(),
        }))
    } else {
        Ok(None)
    }
}

fn is_supported_image(path: &Path) -> bool {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg"
    )
}

#[tauri::command]
pub fn list_workspace(root: String) -> Result<WorkspaceEntry, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    build_entry(&root_path, &root_path)?.ok_or_else(|| "workspace not readable".into())
}

#[tauri::command]
pub fn directory_has_entries(root: String) -> Result<bool, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("workspace root must be a directory".into());
    }
    let mut entries = fs::read_dir(root_path).map_err(|e| format!("read_dir failed: {e}"))?;
    Ok(entries.next().is_some())
}

#[tauri::command]
pub fn inspect_workspace_folder(root: String) -> Result<WorkspaceFolderInspection, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("workspace root must be a directory".into());
    }
    let mut entries = Vec::new();
    let mut project_markers = Vec::new();
    let mut okf_markers = Vec::new();
    let mut has_markdown = false;
    for entry in fs::read_dir(&root_path).map_err(|e| format!("read_dir failed: {e}"))? {
        let entry = entry.map_err(|e| format!("read_dir failed: {e}"))?;
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.path().extension().and_then(|value| value.to_str()) == Some("md") {
            has_markdown = true;
        }
        if PROJECT_ROOT_MARKERS
            .iter()
            .any(|marker| marker == &name.as_str())
        {
            project_markers.push(name.clone());
        }
        if OKF_ROOT_MARKERS
            .iter()
            .any(|marker| marker == &name.as_str())
        {
            okf_markers.push(name.clone());
        }
        entries.push(name);
    }
    entries.sort();
    project_markers.sort();
    okf_markers.sort();
    let name = root_path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| root_path.to_string_lossy().to_string());
    Ok(WorkspaceFolderInspection {
        path: root_path.to_string_lossy().to_string(),
        name,
        entries,
        project_markers,
        okf_markers,
        has_markdown,
    })
}

#[tauri::command]
pub fn initialize_workspace(root: String, title: String) -> Result<(), String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("workspace root must be a directory".into());
    }
    let index_path = root_path.join("index.md");
    if !index_path.exists() {
        let safe_title = title.trim();
        let heading = if safe_title.is_empty() {
            "Onyx Workspace"
        } else {
            safe_title
        };
        let contents = format!(
            "---\nokf_version: \"{OKF_AUTHOR_VERSION}\"\n---\n\n# {heading}\n\n<!-- onyxwriter:index:start -->\n## Documents\n\n- No concept documents yet.\n<!-- onyxwriter:index:end -->\n"
        );
        fs::write(index_path, contents).map_err(|e| format!("initialize index failed: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn import_image_asset(root: String, source_path: String) -> Result<String, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("bundle not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("bundle root must be a directory".into());
    }
    let source = fs::canonicalize(source_path).map_err(|e| format!("image not found: {e}"))?;
    if !source.is_file() {
        return Err("selected image must be a file".into());
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg"
    ) {
        return Err("unsupported image type".into());
    }
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("image");
    let safe_stem = sanitize_asset_stem(stem);
    let asset_dir = root_path.join("assets").join("images");
    fs::create_dir_all(&asset_dir).map_err(|e| format!("create asset folder failed: {e}"))?;

    let mut counter = 0;
    loop {
        let filename = if counter == 0 {
            format!("{safe_stem}.{extension}")
        } else {
            format!("{safe_stem}-{counter}.{extension}")
        };
        let destination = asset_dir.join(&filename);
        if !destination.exists() {
            fs::copy(&source, &destination).map_err(|e| format!("copy image failed: {e}"))?;
            return Ok(format!("assets/images/{filename}"));
        }
        counter += 1;
    }
}

fn sanitize_asset_stem(value: &str) -> String {
    let mut out = String::new();
    for character in value.chars() {
        if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
            out.push(character);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "image".into()
    } else {
        trimmed.into()
    }
}

fn image_mime_for_extension(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

#[tauri::command]
pub fn read_workspace_asset(root: String, relative_path: String) -> Result<WorkspaceAsset, String> {
    let root_path = fs::canonicalize(&root).map_err(|e| format!("bundle not found: {e}"))?;
    if !root_path.is_dir() {
        return Err("bundle root must be a directory".into());
    }
    let path = resolve_under_root(&root, &relative_path)?;
    let canonical_path = fs::canonicalize(&path).map_err(|e| format!("asset not found: {e}"))?;
    if !canonical_path.starts_with(&root_path) {
        return Err("asset escapes bundle".into());
    }
    if !canonical_path.is_file() {
        return Err("asset must be a file".into());
    }
    let extension = canonical_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime_type =
        image_mime_for_extension(&extension).ok_or_else(|| "unsupported image type".to_string())?;
    let data = fs::read(&canonical_path).map_err(|e| format!("asset read failed: {e}"))?;
    Ok(WorkspaceAsset {
        mime_type: mime_type.into(),
        data,
    })
}

#[tauri::command]
pub fn read_text_file(root: String, relative_path: String) -> Result<String, String> {
    let path = resolve_under_root(&root, &relative_path)?;
    fs::read_to_string(path).map_err(|e| format!("read failed: {e}"))
}

#[tauri::command]
pub fn write_text_file(
    root: String,
    relative_path: String,
    contents: String,
) -> Result<(), String> {
    let path = resolve_under_root(&root, &relative_path)?;
    if path.extension().and_then(|v| v.to_str()) != Some("md") {
        return Err("only Markdown files can be written".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create parent failed: {e}"))?;
    }
    let tmp = path.with_extension("md.tmp");
    {
        let mut file = fs::File::create(&tmp).map_err(|e| format!("temp write failed: {e}"))?;
        file.write_all(contents.as_bytes())
            .map_err(|e| format!("write failed: {e}"))?;
        file.sync_all().map_err(|e| format!("sync failed: {e}"))?;
    }
    fs::rename(tmp, path).map_err(|e| format!("replace failed: {e}"))
}

#[tauri::command]
pub fn write_export_file(destination_path: String, contents: String) -> Result<(), String> {
    let path = PathBuf::from(destination_path);
    if !path.is_absolute() {
        return Err("export destination must be an absolute path".into());
    }
    if path.exists() && path.is_dir() {
        return Err("export destination must be a file".into());
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "md" | "txt" | "rtf") {
        return Err("export supports .md, .txt, and .rtf files".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create export folder failed: {e}"))?;
    }
    let tmp_extension = if extension.is_empty() {
        "tmp".to_string()
    } else {
        format!("{extension}.tmp")
    };
    let tmp = path.with_extension(tmp_extension);
    {
        let mut file =
            fs::File::create(&tmp).map_err(|e| format!("export temp write failed: {e}"))?;
        file.write_all(contents.as_bytes())
            .map_err(|e| format!("export write failed: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("export sync failed: {e}"))?;
    }
    fs::rename(tmp, path).map_err(|e| format!("export replace failed: {e}"))
}

#[tauri::command]
pub fn reveal_path(root: String, relative_path: String) -> Result<(), String> {
    let path = resolve_under_root(&root, &relative_path)?;
    if !path.exists() {
        return Err("document not found".into());
    }

    #[cfg(target_os = "macos")]
    let status = Command::new("open")
        .arg("-R")
        .arg(&path)
        .status()
        .map_err(|e| format!("share reveal failed: {e}"))?;

    #[cfg(target_os = "windows")]
    let status = Command::new("explorer")
        .arg(format!("/select,{}", path.to_string_lossy()))
        .status()
        .map_err(|e| format!("share reveal failed: {e}"))?;

    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("xdg-open")
        .arg(path.parent().unwrap_or_else(|| Path::new("/")))
        .status()
        .map_err(|e| format!("share reveal failed: {e}"))?;

    if status.success() {
        Ok(())
    } else {
        Err("share reveal command failed".into())
    }
}

#[tauri::command]
pub fn create_folder(root: String, relative_path: String) -> Result<(), String> {
    let path = resolve_under_root(&root, &relative_path)?;
    fs::create_dir_all(path).map_err(|e| format!("create folder failed: {e}"))
}

#[tauri::command]
pub fn create_markdown_file(
    root: String,
    relative_path: String,
    contents: String,
) -> Result<(), String> {
    let path = resolve_under_root(&root, &relative_path)?;
    if path.extension().and_then(|v| v.to_str()) != Some("md") {
        return Err("concept files must end in .md".into());
    }
    if path.exists() {
        return Err("file already exists".into());
    }
    write_text_file(root, relative_path, contents)
}

#[tauri::command]
pub fn rename_path(
    root: String,
    relative_path: String,
    new_name: String,
) -> Result<String, String> {
    if new_name.contains('/') || new_name.contains('\\') || new_name.trim().is_empty() {
        return Err("new name must be a single path segment".into());
    }
    let from = resolve_under_root(&root, &relative_path)?;
    let to = from
        .parent()
        .ok_or_else(|| "cannot rename workspace root".to_string())?
        .join(new_name);
    fs::rename(&from, &to).map_err(|e| format!("rename failed: {e}"))?;
    let root_path = fs::canonicalize(root).map_err(|e| format!("workspace not found: {e}"))?;
    rel_string(&root_path, &to)
}

#[tauri::command]
pub fn move_path(
    root: String,
    relative_path: String,
    destination_path: String,
) -> Result<(), String> {
    let from = resolve_under_root(&root, &relative_path)?;
    let to = resolve_under_root(&root, &destination_path)?;
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create parent failed: {e}"))?;
    }
    fs::rename(from, to).map_err(|e| format!("move failed: {e}"))
}

#[tauri::command]
pub fn delete_path(root: String, relative_path: String) -> Result<(), String> {
    let path = resolve_under_root(&root, &relative_path)?;
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| format!("delete folder failed: {e}"))
    } else {
        fs::remove_file(path).map_err(|e| format!("delete file failed: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn read_workspace_asset_returns_svg_mime_and_data() {
        let root = temp_workspace("svg_asset");
        let asset_dir = root.join("assets").join("images");
        fs::create_dir_all(&asset_dir).expect("asset dir");
        fs::write(
            asset_dir.join("diagram.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
        )
        .expect("svg file");

        let asset = read_workspace_asset(
            root.to_string_lossy().to_string(),
            "assets/images/diagram.svg".into(),
        )
        .expect("asset");

        assert_eq!(asset.mime_type, "image/svg+xml");
        assert!(!asset.data.is_empty());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn read_workspace_asset_rejects_traversal() {
        let root = temp_workspace("svg_asset_traversal");
        fs::create_dir_all(&root).expect("workspace dir");

        let error =
            read_workspace_asset(root.to_string_lossy().to_string(), "../secret.svg".into())
                .expect_err("traversal rejected");

        assert!(error.contains("path traversal"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn initialize_workspace_authors_current_version_without_overwriting_existing_index() {
        let root = temp_workspace("initialize_current_version");
        fs::create_dir_all(&root).expect("workspace dir");
        initialize_workspace(root.to_string_lossy().to_string(), "Test Bundle".into())
            .expect("initialize");
        let index_path = root.join("index.md");
        let created = fs::read_to_string(&index_path).expect("created index");
        assert!(created.contains("okf_version: \"0.3\""));

        fs::write(&index_path, "legacy stays\n").expect("replace fixture");
        initialize_workspace(root.to_string_lossy().to_string(), "Ignored".into())
            .expect("initialize existing");
        assert_eq!(
            fs::read_to_string(&index_path).expect("existing index"),
            "legacy stays\n"
        );
        fs::remove_dir_all(root).ok();
    }

    fn temp_workspace(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        std::env::temp_dir().join(format!("onyxwriter_{label}_{stamp}"))
    }
}
