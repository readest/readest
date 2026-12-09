//! The dialog plugin's `open`, `save` and `message` for Readest Lite. There is no native dialog (no
//! GTK, and on a Kindle no desktop), so each asks the page to draw one (`picker.js`) and waits for
//! its answer. Picked and saved paths join the fs and asset scopes, as tauri-plugin-dialog's do.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Runtime, State, Webview,
    async_runtime::{Sender, channel},
    plugin::{Builder, TauriPlugin},
};
use tauri_plugin_fs::FsExt;

/// The dialogs the page is drawing, each waiting for its answer: the paths picked or saved, or the
/// value of the button pressed.
#[derive(Default)]
struct Pending {
    next: AtomicU32,
    answers: Mutex<HashMap<u32, Sender<serde_json::Value>>>,
}

/// Has the page draw the dialog `call(id)` names, and waits for its answer.
async fn ask_page<R: Runtime>(
    webview: &Webview<R>,
    pending: &Pending,
    call: impl FnOnce(u32) -> String,
) -> Result<serde_json::Value, String> {
    let id = pending.next.fetch_add(1, Ordering::Relaxed);
    let (tx, mut rx) = channel(1);
    pending.answers.lock().unwrap().insert(id, tx);
    webview.eval(call(id)).map_err(|e| e.to_string())?;
    Ok(rx.recv().await.unwrap_or_default())
}

/// Where a dialog starts: READEST_LITE_DOCUMENTS (the launcher sets the Kindle's documents), or the
/// home folder.
fn documents<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    std::env::var_os("READEST_LITE_DOCUMENTS")
        .map(PathBuf::from)
        .or_else(|| app.path().home_dir().ok())
        .unwrap_or_else(|| "/".into())
}

#[derive(Deserialize)]
struct Filter {
    extensions: Vec<String>,
}

#[derive(Deserialize)]
struct OpenOptions {
    #[serde(default)]
    multiple: bool,
    #[serde(default)]
    directory: bool,
    #[serde(default)]
    filters: Vec<Filter>,
    title: Option<String>,
}

#[tauri::command]
async fn open<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    pending: State<'_, Pending>,
    options: OpenOptions,
) -> Result<serde_json::Value, String> {
    let request = serde_json::json!({
        "start": documents(&app),
        "extensions": extensions(&options.filters),
        "multiple": options.multiple,
        "directory": options.directory,
        "title": options.title,
    });
    let answer = ask_page(&webview, &pending, |id| {
        format!("window.__litePicker.open({id}, {request})")
    })
    .await?;
    let Ok(Some(paths)) = serde_json::from_value::<Option<Vec<PathBuf>>>(answer) else {
        return Ok(serde_json::Value::Null);
    };
    for path in &paths {
        if options.directory {
            let _ = app.fs_scope().allow_directory(path, true);
            let _ = app.asset_protocol_scope().allow_directory(path, true);
        } else {
            let _ = app.fs_scope().allow_file(path);
            let _ = app.asset_protocol_scope().allow_file(path);
        }
    }
    Ok(if options.multiple {
        serde_json::json!(paths)
    } else {
        serde_json::json!(paths.first())
    })
}

fn extensions(filters: &[Filter]) -> Vec<String> {
    filters
        .iter()
        .flat_map(|f| f.extensions.iter().map(|e| e.to_lowercase()))
        .filter(|e| e != "*")
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveOptions {
    default_path: Option<PathBuf>,
    #[serde(default)]
    filters: Vec<Filter>,
    title: Option<String>,
}

/// The folder a save dialog starts in and the name it offers: `default_path`'s, as the native save
/// dialog takes them (a bare name starts in `documents`).
fn save_start(default_path: Option<&Path>, documents: PathBuf) -> (PathBuf, String) {
    let name = default_path
        .and_then(Path::file_name)
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let dir = default_path
        .and_then(Path::parent)
        .filter(|d| d.is_absolute() && d.is_dir())
        .map_or(documents, Path::to_path_buf);
    (dir, name)
}

/// Save As (exports, Backup): the path to write, which joins the fs and asset scopes, or None when
/// cancelled.
#[tauri::command]
async fn save<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    pending: State<'_, Pending>,
    options: SaveOptions,
) -> Result<Option<PathBuf>, String> {
    let (start, name) = save_start(options.default_path.as_deref(), documents(&app));
    let request = serde_json::json!({
        "start": start,
        "name": name,
        "extensions": extensions(&options.filters),
        "title": options.title,
    });
    let answer = ask_page(&webview, &pending, |id| {
        format!("window.__litePicker.save({id}, {request})")
    })
    .await?;
    let Ok(Some(path)) = serde_json::from_value::<Option<PathBuf>>(answer) else {
        return Ok(None);
    };
    let _ = app.fs_scope().allow_file(&path);
    let _ = app.asset_protocol_scope().allow_file(&path);
    Ok(Some(path))
}

/// The buttons of a message dialog, as the dialog plugin's JS sends them (`buttonsToRust`).
#[derive(Deserialize, Default)]
enum Buttons {
    #[default]
    Ok,
    OkCancel,
    YesNo,
    YesNoCancel,
    OkCustom(String),
    OkCancelCustom(String, String),
    YesNoCancelCustom(String, String, String),
}

impl Buttons {
    /// Each button's text and the value pressing it gives, as tauri-plugin-dialog's
    /// MessageDialogResult serializes it: `Ok`, `Cancel`, `Yes` or `No`, or a custom button's text.
    fn labels(self) -> Vec<(String, String)> {
        let standard = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(text, value)| (text.to_string(), value.to_string()))
                .collect()
        };
        let custom = |texts: Vec<String>| texts.into_iter().map(|t| (t.clone(), t)).collect();
        match self {
            Buttons::Ok => standard(&[("OK", "Ok")]),
            Buttons::OkCancel => standard(&[("OK", "Ok"), ("Cancel", "Cancel")]),
            Buttons::YesNo => standard(&[("Yes", "Yes"), ("No", "No")]),
            Buttons::YesNoCancel => standard(&[("Yes", "Yes"), ("No", "No"), ("Cancel", "Cancel")]),
            Buttons::OkCustom(ok) => custom(vec![ok]),
            Buttons::OkCancelCustom(ok, cancel) => custom(vec![ok, cancel]),
            Buttons::YesNoCancelCustom(yes, no, cancel) => custom(vec![yes, no, cancel]),
        }
    }
}

/// A message, or a question (readest-app's `ask`, which checks for the OK button's value): the
/// value of the button pressed.
#[tauri::command]
async fn message<R: Runtime>(
    webview: Webview<R>,
    pending: State<'_, Pending>,
    message: String,
    title: Option<String>,
    buttons: Option<Buttons>,
) -> Result<String, String> {
    let request = serde_json::json!({
        "message": message,
        "title": title,
        "buttons": buttons.unwrap_or_default().labels(),
    });
    let answer = ask_page(&webview, &pending, |id| {
        format!("window.__litePicker.message({id}, {request})")
    })
    .await?;
    Ok(answer.as_str().unwrap_or("Cancel").to_string())
}

/// The page's answer to dialog `id`: the paths picked or saved (none when cancelled), or the value
/// of the button pressed.
#[tauri::command]
fn pick(pending: State<'_, Pending>, id: u32, answer: serde_json::Value) {
    if let Some(tx) = pending.answers.lock().unwrap().remove(&id) {
        let _ = tx.try_send(answer);
    }
}

#[derive(Serialize, Debug, PartialEq, Clone)]
struct Entry {
    name: String,
    dir: bool,
}

/// A folder's sub-folders, then its files with one of `extensions` (any when empty; none when
/// picking a folder), each sorted by name. Hidden entries and KOReader's `.sdr` folders (a book's
/// settings, kept beside it on e-readers) are left out.
#[tauri::command]
fn list_dir(path: PathBuf, extensions: Vec<String>, directory: bool) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    for e in std::fs::read_dir(&path)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let name = e.file_name().to_string_lossy().into_owned();
        let dir = e.path().is_dir();
        let skip = if dir {
            name.ends_with(".sdr")
        } else {
            directory || !has_extension(&name, &extensions)
        };
        if name.starts_with('.') || skip {
            continue;
        }
        entries.push(Entry { name, dir });
    }
    entries.sort_by_key(|e| (!e.dir, e.name.to_lowercase()));
    Ok(entries)
}

fn has_extension(name: &str, extensions: &[String]) -> bool {
    extensions.is_empty()
        || Path::new(name)
            .extension()
            .is_some_and(|x| extensions.contains(&x.to_string_lossy().to_lowercase()))
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("dialog")
        .invoke_handler(tauri::generate_handler![
            open, save, message, pick, list_dir
        ])
        .setup(|app, _| {
            app.manage(Pending::default());
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::{Buttons, Entry, list_dir, save_start};

    /// readest-app's `ask` checks for the OK button's value ("Yes", or its custom text): each
    /// button set the dialog plugin's JS sends gives the values tauri-plugin-dialog returns.
    #[test]
    fn buttons_give_the_dialog_plugins_values() {
        let labels = |json: &str| {
            serde_json::from_str::<Option<Buttons>>(json)
                .unwrap()
                .unwrap_or_default()
                .labels()
        };
        let pairs = |p: &[(&str, &str)]| -> Vec<(String, String)> {
            p.iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect()
        };
        assert_eq!(labels(r#""YesNo""#), pairs(&[("Yes", "Yes"), ("No", "No")]));
        assert_eq!(
            labels(r#""OkCancel""#),
            pairs(&[("OK", "Ok"), ("Cancel", "Cancel")])
        );
        assert_eq!(labels("null"), pairs(&[("OK", "Ok")]));
        assert_eq!(
            labels(r#"{"OkCancelCustom":["Delete","Keep"]}"#),
            pairs(&[("Delete", "Delete"), ("Keep", "Keep")])
        );
        assert_eq!(
            labels(r#"{"OkCustom":"Got it"}"#),
            pairs(&[("Got it", "Got it")])
        );
    }

    /// Save As starts in the default path's folder with its name offered; a bare name, or a folder
    /// that isn't there, starts in the documents folder.
    #[test]
    fn save_starts_where_the_default_path_is() {
        let docs = PathBuf::from("/mnt/us/documents");
        let tmp = std::env::temp_dir();
        let start = |p: Option<&str>| save_start(p.map(Path::new), docs.clone());
        assert_eq!(
            start(Some(tmp.join("notes.md").to_str().unwrap())),
            (tmp.clone(), "notes.md".into())
        );
        assert_eq!(
            start(Some("Readest-Backup.zip")),
            (docs.clone(), "Readest-Backup.zip".into())
        );
        assert_eq!(
            start(Some("/no/such/dir/a.md")),
            (docs.clone(), "a.md".into())
        );
        assert_eq!(start(None), (docs.clone(), String::new()));
    }

    #[test]
    fn a_listing_has_folders_then_matching_books() {
        let dir = std::env::temp_dir().join(format!("lite-picker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for d in ["b-folder", "A-folder", ".hidden", "x.sdr"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        for f in ["z.epub", "Alice.EPUB", "notes.txt", ".dot.epub", "c.pdf"] {
            std::fs::write(dir.join(f), b"").unwrap();
        }
        let names = |exts: &[&str], directory| {
            let exts = exts.iter().map(|e| e.to_string()).collect();
            list_dir(dir.clone(), exts, directory).unwrap()
        };
        let entry = |name: &str, dir| Entry {
            name: name.into(),
            dir,
        };
        // KOReader's `.sdr` folders (a book's settings, kept beside it) hold no books
        let folders = vec![entry("A-folder", true), entry("b-folder", true)];
        let mut books = folders.clone();
        books.extend([
            entry("Alice.EPUB", false),
            entry("c.pdf", false),
            entry("z.epub", false),
        ]);
        assert_eq!(names(&["epub", "pdf"], false), books);
        assert_eq!(names(&["epub", "pdf"], true), folders);
        assert_eq!(names(&[], false).len(), 6);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
