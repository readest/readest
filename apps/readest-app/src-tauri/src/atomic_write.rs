// Replaces an app data file so that a crash or power cut leaves the old file or
// the new one, never an empty or partly written one (#8714).
//
// The fs plugin's write truncates the file in place and leaves the new bytes in
// the page cache, so a power cut just after a save can bring the file back
// empty. library.json and its backup are written one after the other, and when
// both come back empty the library opens with no books.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;

use tauri::{AppHandle, Runtime};

#[tauri::command]
pub async fn write_file_atomic<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    contents: String,
) -> Result<(), String> {
    let target =
        crate::transfer_file::ensure_path_allowed(&app, &path).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || replace_file(&target, contents.as_bytes()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("failed to write {path}: {e}"))
}

/// Writes `contents` to a temp file beside `path`, syncs it to disk, and
/// renames it over `path`.
fn replace_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    let Some(name) = path.file_name() else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no file name"));
    };
    // A temp file of its own per write: two saves of one file can overlap.
    let tmp = path.with_file_name(format!(
        "{}.{}.tmp",
        name.to_string_lossy(),
        uuid::Uuid::new_v4().simple()
    ));
    let written = File::create(&tmp)
        .and_then(|mut file| {
            file.write_all(contents)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, path));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written?;
    // Sync the directory as well, so the rename itself survives a power cut.
    // Not every filesystem can, and the file is whole either way.
    #[cfg(unix)]
    if let Some(dir) = path.parent() {
        let _ = File::open(dir).and_then(|dir| dir.sync_all());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("atomic-write-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .expect("read test dir")
            .map(|entry| {
                entry
                    .expect("dir entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }

    #[test]
    fn replaces_the_file_and_leaves_no_temp_file() {
        let dir = test_dir("replace");
        let path = dir.join("library.json");
        fs::write(&path, "[old]").unwrap();

        replace_file(&path, b"[new]").unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "[new]");
        assert_eq!(entries(&dir), ["library.json"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creates_a_missing_file() {
        let dir = test_dir("create");
        let path = dir.join("config.json");

        replace_file(&path, b"{}").unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_replace_keeps_the_old_file() {
        let dir = test_dir("fail");
        // A directory where the file should go: the rename over it fails.
        let path = dir.join("settings.json");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("kept"), "old").unwrap();

        assert!(replace_file(&path, b"{}").is_err());

        assert_eq!(fs::read_to_string(path.join("kept")).unwrap(), "old");
        assert_eq!(entries(&dir), ["settings.json"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn overlapping_saves_each_leave_a_whole_file() {
        let dir = test_dir("overlap");
        let path = dir.join("library.json");
        let contents: Vec<String> = (0..8)
            .map(|i| format!("[{}]", i.to_string().repeat(100_000)))
            .collect();

        std::thread::scope(|scope| {
            for content in &contents {
                let path = &path;
                scope.spawn(move || replace_file(path, content.as_bytes()).unwrap());
            }
        });

        assert!(contents.contains(&fs::read_to_string(&path).unwrap()));
        assert_eq!(entries(&dir), ["library.json"]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
