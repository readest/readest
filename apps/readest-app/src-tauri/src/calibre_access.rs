use crate::calibre_scope::{canonical_catalog, CalibreScope, NOT_AUTHORIZED};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

#[derive(Default)]
pub(crate) struct CalibreAccess {
    scope: CalibreScope,
    picker: Mutex<()>,
}

#[cfg(desktop)]
fn pick_directory<R: Runtime>(window: &WebviewWindow<R>) -> Result<Option<PathBuf>, String> {
    use tauri_plugin_dialog::DialogExt;
    window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Choose the linked Calibre library to allow writes")
        .blocking_pick_folder()
        .map(|path| path.into_path().map_err(|error| error.to_string()))
        .transpose()
}

#[cfg(target_os = "android")]
fn pick_directory<R: Runtime>(window: &WebviewWindow<R>) -> Result<Option<PathBuf>, String> {
    use tauri_plugin_native_bridge::NativeBridgeExt;
    let response = window
        .native_bridge()
        .select_directory()
        .map_err(|error| error.to_string())?;
    Ok(if response.cancelled == Some(false) {
        response.path.map(PathBuf::from)
    } else {
        None
    })
}

#[tauri::command]
pub(crate) async fn authorize_calibre_library<R: Runtime>(
    window: WebviewWindow<R>,
    directory: String,
) -> Result<bool, String> {
    if window.label() != "main" && !window.label().starts_with("reader-") {
        return Err(NOT_AUTHORIZED.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let access = window.state::<CalibreAccess>();
        let Ok(_picker) = access.picker.try_lock() else {
            return Ok(false);
        };
        let revision = access.scope.revision()?;
        let Some(requested) = canonical_catalog(&Path::new(&directory).join("metadata.db")) else {
            return Ok(false);
        };
        #[cfg(target_os = "ios")]
        let selection = {
            use tauri_plugin_native_bridge::NativeBridgeExt;
            window
                .native_bridge()
                .bookmarked_directory(&directory)
                .map_err(|error| error.to_string())?
                .path
                .map(PathBuf::from)
        };
        #[cfg(not(target_os = "ios"))]
        let selection = pick_directory(&window)?;
        let Some(picked) = selection else {
            return Ok(false);
        };
        if !access.scope.grant(revision, &requested, &picked)? {
            return Ok(false);
        }
        // The native picker authorizes the same path for the existing file-scope checks.
        if let Some(directory) = requested.parent() {
            crate::allow_dir_in_scopes(window.app_handle(), &directory.to_path_buf());
        }
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn revoke_calibre_library<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(NOT_AUTHORIZED.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<CalibreAccess>()
            .scope
            .revoke()
            .map_err(str::to_string)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn with_authorized_catalog<R: Runtime, T>(
    app: &AppHandle<R>,
    path: &str,
    operation: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    app.state::<CalibreAccess>()
        .scope
        .with_catalog(Path::new(path), |catalog| {
            let allowed = crate::transfer_file::ensure_path_allowed(app, path)
                .map_err(|error| error.to_string())?;
            if allowed != catalog {
                return Err(NOT_AUTHORIZED.into());
            }
            operation(catalog)
        })
}
