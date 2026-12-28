use crate::transfer_file::ensure_path_allowed;
use std::path::Path;
use tauri::{AppHandle, Manager};
use walkdir::{DirEntry, WalkDir};

const FONT_EXTENSIONS: [&str; 4] = ["ttf", "otf", "woff", "woff2"];

#[derive(serde::Serialize)]
pub struct ScannedFile {
    pub path: String,
    pub size: u64,
    /// The font a link leads to, when links are followed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[tauri::command]
pub async fn read_dir<R: tauri::Runtime>(
    app: AppHandle<R>,
    path: String,
    recursive: bool,
    extensions: Vec<String>,
    follow_links: Option<bool>,
) -> Result<Vec<ScannedFile>, String> {
    let resolved = ensure_path_allowed(&app, &path).map_err(|e| e.to_string())?;
    let resolved = resolved.to_string_lossy().into_owned();

    // The walk stats every matching file; on a large watched folder that is
    // thousands of syscalls. A sync command would run them inline on the IPC
    // dispatch thread and freeze the UI on every focus-triggered scan
    // (issue #5494) — offload to the blocking pool like the parsers do.
    tauri::async_runtime::spawn_blocking(move || {
        let follow_links = follow_links.unwrap_or(false);
        let files = read_dir_sync(&resolved, &path, recursive, &extensions, follow_links)?;
        // The folder the user picked doesn't cover what its links lead to. Allow
        // only these fonts, and only until the app quits: unlike `fs_scope`, this
        // scope isn't saved, which rewrites a file for each path (#5494).
        let scope = app.asset_protocol_scope();
        for target in files.iter().filter_map(|file| file.target.as_ref()) {
            if let Err(e) = scope.allow_file(target) {
                log::warn!("RUST: Failed to allow a linked font: {}", e);
            }
        }
        Ok(files)
    })
    .await
    .map_err(|e| format!("join error: {e}"))?
}

/// With `follow_links`, a recursive scan also lists the fonts that links lead
/// to. Other files stay out, since the caller makes what is listed readable.
fn read_dir_sync(
    path: &str,
    requested_path: &str,
    recursive: bool,
    extensions: &[String],
    follow_links: bool,
) -> Result<Vec<ScannedFile>, String> {
    let path_buf = std::path::PathBuf::from(path);
    let mut files = Vec::new();

    let normalized_extensions: Vec<String> =
        extensions.iter().map(|ext| ext.to_lowercase()).collect();

    if recursive {
        // Links in a hidden folder can lead to a whole disk, as Wine's do.
        let is_visible = |entry: &DirEntry| {
            !follow_links
                || entry.depth() == 0
                || !entry.file_name().to_string_lossy().starts_with('.')
        };
        let walk = WalkDir::new(path).follow_links(follow_links).into_iter();
        for entry_result in walk.filter_entry(is_visible) {
            match entry_result {
                Ok(entry) => {
                    if entry.file_type().is_file() {
                        if let Some(mut scanned_file) =
                            process_file_entry(entry.path(), &normalized_extensions)
                        {
                            if follow_links {
                                let Ok(target) = entry.path().canonicalize() else {
                                    continue;
                                };
                                // `path` has no links, so only a linked file differs.
                                if target != entry.path() {
                                    if !is_font(&target) {
                                        continue;
                                    }
                                    scanned_file.target =
                                        Some(target.to_string_lossy().into_owned());
                                }
                            }
                            files.push(scanned_file);
                        }
                    }
                }
                // The folder itself can't be read. One that is gone still
                // reads as empty.
                Err(e)
                    if e.depth() == 0
                        && e.io_error().map(|io| io.kind())
                            != Some(std::io::ErrorKind::NotFound) =>
                {
                    return Err(format!("Failed to read directory: {}", e));
                }
                Err(e) => {
                    log::warn!("RUST: Skipping file due to error: {}", e);
                }
            }
        }
    } else {
        match std::fs::read_dir(&path_buf) {
            Ok(entries) => {
                for entry_result in entries {
                    match entry_result {
                        Ok(entry) => {
                            let path = entry.path();
                            if path.is_file() {
                                if let Some(scanned_file) =
                                    process_file_entry(&path, &normalized_extensions)
                                {
                                    files.push(scanned_file);
                                }
                            }
                        }
                        Err(e) => {
                            log::warn!("RUST: Skipping entry due to error: {}", e);
                        }
                    }
                }
            }
            Err(e) => {
                return Err(format!("Failed to read directory: {}", e));
            }
        }
    }

    // Callers strip the requested root to obtain relative paths. Preserve its
    // spelling even when authorization resolves symlinks or Windows prefixes.
    let respell = |file: &str| {
        let relative = Path::new(file).strip_prefix(&path_buf)?;
        let requested = Path::new(requested_path).join(relative);
        Ok::<_, std::path::StripPrefixError>(requested.to_string_lossy().into_owned())
    };
    for file in &mut files {
        file.path = respell(&file.path).map_err(|e| e.to_string())?;
        // A link to a file of the same folder names it as its own entry does.
        if let Some(Ok(target)) = file.target.as_deref().map(respell) {
            file.target = Some(target);
        }
    }
    Ok(files)
}

fn is_font(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| FONT_EXTENSIONS.contains(&ext.to_string_lossy().to_lowercase().as_str()))
}

fn process_file_entry(path: &Path, extensions: &[String]) -> Option<ScannedFile> {
    if extensions.is_empty() || extensions.contains(&"*".to_string()) {
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        return Some(ScannedFile {
            path: path.to_string_lossy().to_string(),
            size,
            target: None,
        });
    } else if let Some(ext) = path.extension() {
        let ext_str = ext.to_string_lossy().to_lowercase();
        if extensions.contains(&ext_str) {
            let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
            return Some(ScannedFile {
                path: path.to_string_lossy().to_string(),
                size,
                target: None,
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_preserves_requested_root_spelling() {
        let root = std::env::temp_dir().join(format!("readest-scan-{}", std::process::id()));
        std::fs::create_dir_all(root.join("nested")).unwrap();
        std::fs::write(root.join("nested/book.epub"), b"book").unwrap();
        let canonical = root.canonicalize().unwrap();
        let requested = root.join("alias");
        let files = read_dir_sync(
            canonical.to_str().unwrap(),
            requested.to_str().unwrap(),
            true,
            &["epub".into()],
            false,
        )
        .unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(
            files[0].path,
            requested.join("nested/book.epub").to_string_lossy()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    // An empty list would drop the folder's fonts, and back up nothing (#9869).
    #[cfg(unix)]
    #[test]
    fn scan_fails_when_the_folder_cannot_be_read() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("readest-denied-{}", std::process::id()));
        let sub = root.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(root.join("a.ttf"), b"font").unwrap();
        let scan = |path: &Path| {
            let path = path.to_str().unwrap();
            read_dir_sync(path, path, true, &["ttf".into()], false)
        };
        let deny = |path: &Path, mode| {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap()
        };

        deny(&sub, 0o000);
        let with_denied_sub = scan(&root);
        deny(&sub, 0o755);
        deny(&root, 0o000);
        let denied = scan(&root);
        deny(&root, 0o755);
        std::fs::remove_dir_all(&root).unwrap();

        assert!(denied.is_err());
        assert_eq!(with_denied_sub.unwrap().len(), 1);
        // A folder that is gone still reads as an empty one.
        assert!(scan(&root).unwrap().is_empty());
    }

    // GNU Stow and Nix home-manager fill a font folder with links (#9869).
    #[cfg(unix)]
    #[test]
    fn scan_follows_links_to_fonts_only_when_asked() {
        use std::os::unix::fs::symlink;
        let temp = std::env::temp_dir().join(format!("readest-links-{}", std::process::id()));
        let fonts = temp.join("fonts");
        let store = temp.join(".store");
        std::fs::create_dir_all(fonts.join("sub")).unwrap();
        std::fs::create_dir_all(store.join("pkg/.cache")).unwrap();
        let write = |path: &Path| std::fs::write(path, b"font").unwrap();
        write(&fonts.join("own.ttf"));
        for name in ["a.ttf", "b.ttf", "pkg/c.ttf", "pkg/.cache/d.ttf", "key"] {
            write(&store.join(name));
        }
        symlink(store.join("a.ttf"), fonts.join("absolute.ttf")).unwrap();
        symlink("../../.store/b.ttf", fonts.join("sub/relative.ttf")).unwrap();
        symlink(store.join("pkg"), fonts.join("folder")).unwrap();
        symlink("own.ttf", fonts.join("alias.ttf")).unwrap();
        // Not fonts, whatever the links are called.
        symlink(store.join("key"), fonts.join("key.ttf")).unwrap();
        symlink(store.join("gone.ttf"), fonts.join("gone.ttf")).unwrap();
        symlink(&fonts, fonts.join("sub/loop")).unwrap();

        let fonts = fonts.canonicalize().unwrap();
        let store = store.canonicalize().unwrap();
        let scan = |follow_links| {
            let root = fonts.to_str().unwrap();
            let files = read_dir_sync(root, "/picked", true, &["ttf".into()], follow_links);
            let mut files: Vec<_> = files
                .unwrap()
                .into_iter()
                .map(|file| (file.path, file.target))
                .collect();
            files.sort();
            files
        };
        let linked = |name: &str| Some(store.join(name).to_string_lossy().into_owned());

        let (all, own) = (scan(true), scan(false));
        std::fs::remove_dir_all(&temp).unwrap();
        assert_eq!(own, [("/picked/own.ttf".into(), None)]);
        assert_eq!(
            all,
            [
                ("/picked/absolute.ttf".into(), linked("a.ttf")),
                // The same spelling as the file's own entry.
                ("/picked/alias.ttf".into(), Some("/picked/own.ttf".into())),
                ("/picked/folder/c.ttf".into(), linked("pkg/c.ttf")),
                ("/picked/own.ttf".into(), None),
                ("/picked/sub/relative.ttf".into(), linked("b.ttf")),
            ]
        );
    }
}
