//! Readest Lite: readest-app's frontend on tauri-runtime-blitz, with the plugins and commands its
//! startup reaches.

// readest-app's cover thumbnails: the library shows each cover shrunk to 512 px, made once in the
// cache folder. Blitz keeps every image it decodes at full size, and the renderer a copy of it, so
// a library of synced 1400x2100 covers (about 24 MB each) ran a Kindle out of memory.
// Formatted as readest-app formats it (style edition 2021), not as Lite does.
#[path = "../../../readest-app/src-tauri/src/cover_thumbnail.rs"]
#[rustfmt::skip]
mod cover_thumbnail;
mod picker;
// readest-app's handler: on Linux it reads books through `http://rangefile.localhost/`, within
// the asset scope.
#[path = "../../../readest-app/src-tauri/src/range_file.rs"]
mod range_file;
mod transfer;
mod update;

// readest-app's native parsers, as its desktop build runs them: an EPUB's or a MOBI's metadata and
// cover at import, an EPUB's package and navigation when it opens, a comic's page sizes for
// spreads. Without them readest-app parses in JS (QuickJS here), slower and with more memory.
#[path = "../../../readest-app/src-tauri/src/comic_parser.rs"]
#[rustfmt::skip]
mod comic_parser;
#[path = "../../../readest-app/src-tauri/src/epub_parser.rs"]
#[rustfmt::skip]
mod epub_parser;
#[path = "../../../readest-app/src-tauri/src/mobi_parser.rs"]
#[rustfmt::skip]
mod mobi_parser;
// The parsers' shared hashing and cover sizing, and the sizes cover_thumbnail.rs takes.
#[path = "../../../readest-app/src-tauri/src/parser_common.rs"]
#[rustfmt::skip]
mod parser_common;
// readest-app's Backup and Restore (a library zip written and read on the Rust side) and its
// folder import's scan.
#[path = "../../../readest-app/src-tauri/src/backup_zip.rs"]
#[rustfmt::skip]
mod backup_zip;
#[path = "../../../readest-app/src-tauri/src/dir_scanner.rs"]
#[rustfmt::skip]
mod dir_scanner;
// readest-app's Read Aloud pack writer: compaction writes a chapter's pack from the book's TTS
// cache database in Rust. Without it a chapter of cached sentences stays unpacked.
#[path = "../../../readest-app/src-tauri/src/tts_pack.rs"]
#[rustfmt::skip]
mod tts_pack;
// readest-app's atomic save: library.json, its backup and each book's config go to a synced temp
// file renamed over the old one, so a crash or power cut leaves the old file or the new one.
#[path = "../../../readest-app/src-tauri/src/atomic_write.rs"]
#[rustfmt::skip]
mod atomic_write;

/// The path check cover_thumbnail.rs and atomic_write.rs take from readest-app's transfer_file.rs.
mod transfer_file {
    pub(crate) use crate::transfer::ensure_path_allowed;
}

use std::path::{Path, PathBuf};

use tauri::Manager;
use tauri_plugin_fs::FsExt;

/// Stubs of Readest's own commands (src-tauri/src/lib.rs) that the app service calls at start.
#[tauri::command]
fn get_executable_dir() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_string_lossy().into_owned()))
        .unwrap_or_default()
}

#[tauri::command]
fn set_webview_info(user_agent: String) {
    let _ = user_agent;
}

#[tauri::command]
fn is_updater_disabled() -> bool {
    update::package().is_none()
}

/// readest-app's lib.rs: the sign-in page asks for USE_CUSTOM_OAUTH.
#[tauri::command]
fn get_environment_variable(name: &str) -> String {
    std::env::var(name).unwrap_or_default()
}

/// readest-app's lib.rs: queried on Windows only, so on Linux About shows the label it reads from
/// the user agent.
#[tauri::command]
fn get_webview_version() -> Option<()> {
    None
}

/// readest-app's spawn_fresh_browser.rs: does nothing on Linux, where the default-browser open
/// already covered the sign-in redirect.
#[tauri::command]
async fn spawn_fresh_browser(url: String) -> Result<(), String> {
    let _ = url;
    Ok(())
}

/// readest-app's web_browser.rs: updates the chrome of every open in-app browser window. Lite opens
/// none.
#[tauri::command]
fn set_web_browser_status(status: serde_json::Value) -> Result<(), String> {
    let _ = status;
    Ok(())
}

/// readest-app's lib.rs: a picked file or folder, or a folder of books read in place, also loads
/// through the asset protocol. Only paths the fs scope already grants are widened.
#[tauri::command]
fn allow_paths_in_scopes<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    paths: Vec<String>,
    is_directory: bool,
) {
    for path in paths
        .iter()
        .filter(|p| !p.is_empty())
        .map(std::path::PathBuf::from)
    {
        if !app.fs_scope().is_allowed(&path) {
            log::warn!("allow_paths_in_scopes refused (path not in fs_scope): {path:?}");
            continue;
        }
        let assets = app.asset_protocol_scope();
        let granted = if is_directory {
            app.fs_scope()
                .allow_directory(&path, true)
                .and(assets.allow_directory(&path, true))
        } else {
            app.fs_scope()
                .allow_file(&path)
                .and(assets.allow_file(&path))
        };
        if let Err(e) = granted {
            log::error!("Failed to allow {path:?} in scopes: {e}");
        }
    }
}

/// Book paths (or `file://` URLs) from the command line, as readest-app's desktop build takes them.
fn files_from_args() -> Vec<std::path::PathBuf> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            url::Url::parse(&a)
                .ok()
                .and_then(|u| u.to_file_path().ok())
                .unwrap_or_else(|| a.into())
        })
        .collect()
}

/// The plugins Readest Lite registers.
fn plugins<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .plugin(tauri_plugin_fs::init())
        // Readest's portable mode: a settings.json next to the executable keeps the settings and
        // the library in that folder, which readest-app's desktop build grants at start.
        .plugin(
            tauri::plugin::Builder::<R>::new("portable")
                .setup(|app, _| {
                    let dir = std::path::PathBuf::from(get_executable_dir());
                    app.fs_scope().allow_directory(&dir, true)?;
                    app.asset_protocol_scope().allow_directory(&dir, true)?;
                    Ok(())
                })
                .build(),
        )
        // After fs: the paths a user grants (picked books, folders read in place, books opened
        // from the command line) stay readable after a relaunch, as in readest-app.
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_turso::init())
        .plugin(picker::init())
}

/// The cover of the last book, if Save Book Cover is on (useAutoSaveBookCover.ts): the one the app has
/// saved, or the library's until a book is opened with the setting on.
fn sleep_cover(config: &Path, data: &Path) -> Option<PathBuf> {
    let settings = std::fs::read(config.join("settings.json")).ok()?;
    let settings: serde_json::Value = serde_json::from_slice(&settings).ok()?;
    let text = |v: &serde_json::Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let saved = text(&settings["savedBookCoverForLockScreen"])?;
    let root = text(&settings["customRootDir"]).map_or(data.to_owned(), PathBuf::from);
    Some(root.join("Readest").join(if saved == "default" {
        format!("Books/{}/cover.png", text(&settings["lastOpenBooks"][0])?)
    } else {
        "Images/last-book-cover.png".to_owned()
    }))
}

#[cfg(target_env = "musl")]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    plugins(tauri::Builder::<tauri_runtime_blitz::BlitzRuntime>::new())
        .register_asynchronous_uri_scheme_protocol(range_file::SCHEME, range_file::handle)
        .invoke_handler(tauri::generate_handler![
            get_executable_dir,
            set_webview_info,
            is_updater_disabled,
            get_environment_variable,
            get_webview_version,
            spawn_fresh_browser,
            set_web_browser_status,
            allow_paths_in_scopes,
            transfer::download_file,
            transfer::upload_file,
            update::install_update,
            epub_parser::parse_epub_metadata,
            epub_parser::parse_epub_full,
            epub_parser::extract_epub_cover_full,
            mobi_parser::parse_mobi_metadata,
            mobi_parser::extract_mobi_cover_full,
            comic_parser::get_comic_page_sizes,
            dir_scanner::read_dir,
            backup_zip::write_backup_zip,
            backup_zip::extract_backup_zip,
            cover_thumbnail::optimize_cover_thumbnails,
            tts_pack::tts_write_pack,
            atomic_write::write_file_atomic
        ])
        .setup(|app| {
            // Books opened with the app: readable through the fs plugin, and handed to the
            // library's open-with import (readest-app's `window.OPEN_WITH_FILES`). Lite has one
            // window and creates no others, so books open in it (`__READEST_SINGLE_WINDOW`), and
            // no browser to open links or a provider's sign-in page in (`__READEST_NO_BROWSER`).
            let files = files_from_args();
            for file in &files {
                app.fs_scope().allow_file(file)?;
            }
            let files: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
            // Covers show as their thumbnails only (`__READEST_COVER_THUMBNAILS_ONLY`), never at full
            // size: see cover_thumbnail above.
            let mut script = format!(
                "window.OPEN_WITH_FILES = {}; window.__READEST_SINGLE_WINDOW = true; window.__READEST_NO_BROWSER = true; window.__READEST_COVER_THUMBNAILS_ONLY = true;",
                serde_json::to_string(&files)?
            );
            // READEST_LITE_EINK=1 (the Kindle launcher): Readest starts in its e-ink mode, as on
            // Android e-ink devices (`__READEST_IS_EINK`).
            if std::env::var("READEST_LITE_EINK").as_deref() == Ok("1") {
                script.push_str(" window.__READEST_IS_EINK = true;");
            }
            // READEST_LITE_DEVICE=Kindle (the Kindle launcher): the agent `fetch` sends names the
            // device, and Readest's device list shows "Readest on Kindle".
            if let Ok(device) = std::env::var("READEST_LITE_DEVICE") {
                let ua = format!("Mozilla/5.0 (Linux; Readest Lite; {device}) Blitz QuickJS");
                script.push_str(&format!(" navigator.userAgent = {};", serde_json::to_string(&ua)?));
            }
            // READEST_LITE_PACKAGE=kindle (the Kindle launcher): what Readest looks for in the update
            // manifests (`__READEST_PACKAGE`).
            if let Some(package) = update::package() {
                script.push_str(&format!(
                    " window.__READEST_PACKAGE = {};",
                    serde_json::to_string(&package)?
                ));
            }
            // BLITZ_TAURI_SLEEP (the Kobo launcher): Lite puts the device to sleep itself, and can show
            // the book's cover then. Readest offers its Save Book Cover for it (`__READEST_SLEEP_COVER`).
            if std::env::var_os("BLITZ_TAURI_SLEEP").is_some() {
                script.push_str(" window.__READEST_SLEEP_COVER = true;");
                let (config, data) = (app.path().app_config_dir()?, app.path().app_data_dir()?);
                let _ = tauri_runtime_blitz::SLEEP_PICTURE
                    .set(Box::new(move || sleep_cover(&config, &data)));
            }
            // READEST_LITE_NO_KEYBOARD, set when building for the Kindle, which has no keyboard for
            // apps to use: Readest shows its own (`__READEST_NO_KEYBOARD`).
            if option_env!("READEST_LITE_NO_KEYBOARD").is_some() {
                script.push_str(" window.__READEST_NO_KEYBOARD = true;");
            }
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Readest Lite")
                .inner_size(494.0, 659.0)
                .initialization_script(&script)
                .initialization_script(include_str!("picker.js"))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
    update::restart_if_asked();
}

#[cfg(test)]
mod tests {
    use tauri::Manager;
    use tauri_plugin_fs::FsExt;

    /// A book picked in Import, a folder read in place or a book opened from the command line
    /// stays readable after a relaunch: Readest checks the file before opening it and offers to
    /// delete the book from the library when it can't.
    #[test]
    fn granted_paths_survive_a_relaunch() {
        let data = std::env::temp_dir().join(format!("readest-lite-scope-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        // Keeps the grant out of the real app data. SAFETY: the other test here reads the
        // environment only through std, which holds the same lock as set_var.
        unsafe { std::env::set_var("XDG_DATA_HOME", &data) };
        let launch = || {
            super::plugins(tauri::Builder::<tauri_runtime_blitz::BlitzRuntime>::new())
                .build(tauri::generate_context!())
                .unwrap()
        };
        let book = std::path::Path::new("/mnt/us/documents/novel.epub");
        let app = launch();
        assert!(!app.fs_scope().is_allowed(book));
        app.fs_scope().allow_file(book).unwrap();
        drop(app);
        let app = launch();
        assert!(
            app.fs_scope().is_allowed(book),
            "the grant is gone after a relaunch"
        );
        let _ = std::fs::remove_dir_all(&data);
    }

    /// A folder of books read in place (granted to the fs scope when picked) also loads through
    /// the asset protocol once the library asks for it; a path outside the fs scope stays refused.
    #[test]
    fn allow_paths_in_scopes_widens_only_granted_paths() {
        // Without persisted-scope: the relaunch test reads the scope file the app data holds.
        let app = tauri::Builder::<tauri_runtime_blitz::BlitzRuntime>::new()
            .plugin(tauri_plugin_fs::init())
            .build(tauri::generate_context!())
            .unwrap();
        let (granted, other) = ("/mnt/us/books-in-place", "/mnt/us/elsewhere");
        app.fs_scope().allow_directory(granted, true).unwrap();
        let paths = vec![granted.to_string(), other.to_string()];
        super::allow_paths_in_scopes(app.handle().clone(), paths, true);
        let assets = app.asset_protocol_scope();
        assert!(
            assets.is_allowed(format!("{granted}/novel.epub")),
            "the granted folder doesn't load"
        );
        assert!(
            !assets.is_allowed(format!("{other}/novel.epub")),
            "a path outside the fs scope loads"
        );
        assert!(!app.fs_scope().is_allowed(format!("{other}/novel.epub")));
    }

    #[test]
    fn a_sleeping_kobo_shows_the_last_books_cover_if_asked_to() {
        let config =
            std::env::temp_dir().join(format!("readest-lite-sleep-{}", std::process::id()));
        std::fs::create_dir_all(&config).unwrap();
        let cover = |settings: &str| {
            std::fs::write(config.join("settings.json"), settings).unwrap();
            super::sleep_cover(&config, "/data".as_ref()).map(|p| p.to_str().unwrap().to_owned())
        };
        let saved = "/data/Readest/Images/last-book-cover.png";
        assert_eq!(cover(r#"{"lastOpenBooks":["a1"]}"#), None);
        assert_eq!(
            cover(r#"{"lastOpenBooks":["a1"],"savedBookCoverForLockScreen":""}"#),
            None
        );
        assert_eq!(
            cover(r#"{"lastOpenBooks":["a1"],"savedBookCoverForLockScreen":"a1"}"#).as_deref(),
            Some(saved)
        );
        // just turned on: no book was opened since
        let on = r#""savedBookCoverForLockScreen":"default""#;
        assert_eq!(
            cover(&format!(r#"{{"lastOpenBooks":["a1","b2"],{on}}}"#)).as_deref(),
            Some("/data/Readest/Books/a1/cover.png")
        );
        assert_eq!(cover(&format!(r#"{{"lastOpenBooks":[],{on}}}"#)), None);
        // as the app restores it from its backup, in lines, with the library moved
        let moved =
            "{\n  \"customRootDir\": \"/mnt/sd\",\n  \"savedBookCoverForLockScreen\": \"a1\"\n}";
        assert_eq!(
            cover(moved).as_deref(),
            Some("/mnt/sd/Readest/Images/last-book-cover.png")
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    /// Readest's portable mode keeps the settings and the library next to the executable when a
    /// settings.json is there (readest-app asks `fs|exists` for it at start): that folder is
    /// readable and writable and its books load, as in readest-app's desktop build.
    #[test]
    fn the_executables_folder_is_granted_for_portable_mode() {
        let data = std::env::temp_dir().join(format!("readest-lite-scope-{}", std::process::id()));
        // SAFETY: as in granted_paths_survive_a_relaunch, which sets the same value.
        unsafe { std::env::set_var("XDG_DATA_HOME", &data) };
        let app = super::plugins(tauri::Builder::<tauri_runtime_blitz::BlitzRuntime>::new())
            .build(tauri::generate_context!())
            .unwrap();
        let dir = std::path::PathBuf::from(super::get_executable_dir());
        for path in [
            dir.join("settings.json"),
            dir.join("Readest/Books/h/book.epub"),
        ] {
            assert!(
                app.fs_scope().is_allowed(&path),
                "{path:?} is out of the fs scope"
            );
            assert!(
                app.asset_protocol_scope().is_allowed(&path),
                "{path:?} is out of the asset protocol scope"
            );
        }
    }
}
