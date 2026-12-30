#[cfg(target_os = "macos")]
#[macro_use]
extern crate cocoa;

#[cfg(target_os = "macos")]
#[macro_use]
extern crate objc;

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "android")]
mod android;

use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;
// These plugins only register on mobile, but capabilities/default.json names
// their permissions and tauri-build resolves those on every target, so the
// crates must stay dependencies everywhere. Mark them used so cargo's
// unused_dependencies lint (Rust 1.100) doesn't flag them on desktop.
#[cfg(desktop)]
use tauri_plugin_biometric as _;
#[cfg(desktop)]
use tauri_plugin_haptics as _;
#[cfg(not(target_os = "ios"))]
use tauri_plugin_sign_in_with_apple as _;

#[cfg(desktop)]
use tauri::{Listener, Url};
mod atomic_write;
mod backup_zip;
#[cfg(target_os = "macos")]
mod browser_cookies_macos;
mod browser_fetch;
#[cfg(all(target_os = "linux", any(feature = "cef", test)))]
mod cef_local_network;
mod clip_url;
mod comic_parser;
mod cover_thumbnail;
mod dir_scanner;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod discord_rpc;
#[cfg(any(target_os = "android", test))]
mod eink_identity;
mod epub_parser;
#[cfg(desktop)]
mod file_reveal;
mod font_preview;
#[cfg(all(target_os = "linux", any(feature = "cef", test)))]
mod linux_display;
#[cfg(all(target_os = "linux", any(feature = "cef", test)))]
mod linux_single_instance;
mod localsend;
#[cfg(target_os = "macos")]
mod macos;
mod media_proxy;
mod mobi_parser;
mod neutts;
mod nightly_update;
mod parser_common;
mod pdf_parser;
mod range_file;
mod sentry_config;
#[cfg(desktop)]
mod spawn_fresh_browser;
mod transfer_file;
mod tts_pack;
mod web_browser;
#[cfg(desktop)]
mod window_state;
#[cfg(target_os = "windows")]
use tauri::webview::ScrollBarStyle;
use tauri::{command, Emitter, WebviewUrl, WebviewWindowBuilder, Window};
#[cfg(target_os = "android")]
use tauri_plugin_native_bridge::register_select_directory_callback;
#[cfg(target_os = "android")]
use tauri_plugin_native_bridge::{NativeBridgeExt, OpenExternalUrlRequest};
use tauri_plugin_oauth::start;
#[cfg(not(target_os = "android"))]
use tauri_plugin_opener::OpenerExt;
use transfer_file::{cancel_download, download_file, upload_file};

#[cfg(any(desktop, target_os = "ios"))]
fn allow_file_in_scopes<R: tauri::Runtime>(app: &AppHandle<R>, files: Vec<PathBuf>) {
    let fs_scope = app.fs_scope();
    let asset_protocol_scope = app.asset_protocol_scope();
    for file in &files {
        if let Err(e) = fs_scope.allow_file(file) {
            log::error!("Failed to allow file in fs_scope: {e}");
        } else {
            log::debug!("Allowed file in fs_scope: {file:?}");
        }
        if let Err(e) = asset_protocol_scope.allow_file(file) {
            log::error!("Failed to allow file in asset_protocol_scope: {e}");
        } else {
            log::debug!("Allowed file in asset_protocol_scope: {file:?}");
        }
    }
}

fn allow_dir_in_scopes<R: tauri::Runtime>(app: &AppHandle<R>, dir: &PathBuf) {
    let fs_scope = app.fs_scope();
    let asset_protocol_scope = app.asset_protocol_scope();
    if let Err(e) = fs_scope.allow_directory(dir, true) {
        log::error!("Failed to allow directory in fs_scope: {e}");
    } else {
        log::info!("Allowed directory in fs_scope: {dir:?}");
    }
    if let Err(e) = asset_protocol_scope.allow_directory(dir, true) {
        log::error!("Failed to allow directory in asset_protocol_scope: {e}");
    } else {
        log::info!("Allowed directory in asset_protocol_scope: {dir:?}");
    }
}

/// Frontend-callable shim around [`allow_file_in_scopes`] /
/// [`allow_dir_in_scopes`]. Used after dialog-based file/folder pickers
/// because the Tauri `dialog` plugin only auto-grants `fs_scope`, not
/// `asset_protocol_scope` — and our importer relies on the asset
/// protocol (`RemoteFile`) to read user-selected files. Without this,
/// importing a book from e.g. `~/Downloads/...` fails with
/// "asset protocol not configured to allow the path".
///
/// Granted scopes are persisted across app restarts thanks to
/// `tauri_plugin_persisted_scope`, so re-picking the same file isn't
/// required after the first allow call.
///
/// Security:
///
///   - On desktop and Android, this command refuses to extend `asset_protocol_scope`
///     for any path that is not already allowed in `fs_scope`. The
///     `fs_scope` there is populated only by the Tauri `dialog` plugin
///     (when the user picks through the OS picker) or by
///     `tauri_plugin_persisted_scope` (which restores prior dialog
///     grants on startup). That gate constrains the command to
///     user-selected paths only — otherwise any frontend code
///     (including a future XSS via book content, OPDS HTML, dictionary
///     lookups, or a compromised dependency) could invoke it with an
///     arbitrary path like `/` or `~/.ssh` and gain persistent read
///     access to the entire user home directory via the asset
///     protocol.
///
///   - On iOS, the `fs_scope` gate is intentionally skipped: the iOS
///     directory/file picker (`UIDocumentPickerViewController`) does
///     not flow through Tauri's dialog plugin, and we keep the only
///     persistent record of user-authorised paths inside the
///     native-bridge plugin's security-scoped bookmark store
///     (`FolderBookmarkStore` in NativeBridgePlugin.swift). The
///     OS sandbox itself is the access-control boundary: the process
///     can only read paths for which it holds a security-scoped
///     resource (granted by the system picker, persisted via
///     bookmark). Widening Tauri's `fs_scope`/`asset_protocol_scope`
///     to those same paths cannot escalate access beyond what the OS
///     already grants — it just lets the fs / dir-scanner layers
///     route reads through the path the WebView gave them. The
///     frontend layer also keeps the list of folder roots in
///     `settings.externalLibraryFolders` and re-issues this call on
///     every launch, so the in-memory scope set stays in sync with
///     the user's persisted intent.
#[command]
fn allow_paths_in_scopes<R: tauri::Runtime>(
    _app: AppHandle<R>,
    _paths: Vec<String>,
    _is_directory: bool,
) {
    #[cfg(desktop)]
    {
        let fs_scope = _app.fs_scope();
        for raw in _paths {
            if raw.is_empty() {
                continue;
            }
            let path = PathBuf::from(&raw);
            if !fs_scope.is_allowed(&path) {
                log::warn!("allow_paths_in_scopes refused (path not in fs_scope): {path:?}");
                continue;
            }
            if _is_directory {
                allow_dir_in_scopes(&_app, &path);
            } else {
                allow_file_in_scopes(&_app, vec![path]);
            }
        }
    }
    #[cfg(target_os = "ios")]
    {
        // The iOS picker hands us a security-scoped URL whose POSIX
        // path lives outside any of our static fs_scope globs (e.g.
        // File Provider Storage, iCloud Drive, third-party providers).
        // Without explicitly widening fs_scope/asset_protocol_scope
        // here, both `dir_scanner::read_dir` and the fs plugin's
        // `readDir` would reject the path even though the OS sandbox
        // already grants us access via the held security-scoped
        // resource. See the security comment above.
        for raw in _paths {
            if raw.is_empty() {
                continue;
            }
            let path = PathBuf::from(&raw);
            if _is_directory {
                allow_dir_in_scopes(&_app, &path);
            } else {
                allow_file_in_scopes(&_app, vec![path]);
            }
        }
    }
    #[cfg(target_os = "android")]
    {
        // Files go through SAF / content-URIs. The folder picker allows a folder
        // in both scopes (register_select_directory_callback), but only fs_scope
        // is kept for the next start, and `rangefile` checks the other one.
        if _is_directory {
            for path in _paths {
                if !_app.fs_scope().is_allowed(&path) {
                    log::warn!("allow_paths_in_scopes refused (path not in fs_scope): {path:?}");
                } else if let Err(e) = _app.asset_protocol_scope().allow_directory(&path, true) {
                    log::error!("Failed to allow directory in asset_protocol_scope: {e}");
                }
            }
        }
    }
}

#[cfg(desktop)]
fn get_files_from_argv(argv: Vec<String>) -> Vec<PathBuf> {
    let mut files = Vec::new();
    // NOTICE: `args` may include URL protocol (`your-app-protocol://`)
    // or arguments (`--`) if your app supports them.
    // files may also be passed as `file://path/to/file`
    for (_, maybe_file) in argv.iter().enumerate().skip(1) {
        // skip flags like -f or --flag
        if maybe_file.starts_with("-") {
            continue;
        }
        // handle `file://` path urls and skip other urls
        if let Ok(url) = Url::parse(maybe_file) {
            if let Ok(path) = url.to_file_path() {
                files.push(path);
            } else if url.scheme() != "readest" && url.scheme() != "readest-onedrive" {
                // App deep links (readest://book/.../annotation/...) are
                // routed by the deep-link plugin, not imported as files.
                files.push(PathBuf::from(maybe_file))
            }
        } else {
            files.push(PathBuf::from(maybe_file))
        }
    }
    files
}

#[cfg(desktop)]
fn set_window_open_with_files<R: tauri::Runtime>(app: &AppHandle<R>, files: Vec<PathBuf>) {
    let files = files
        .into_iter()
        .map(|f| {
            let file = f
                .to_string_lossy()
                .replace("\\", "\\\\")
                .replace("\"", "\\\"");
            format!("\"{file}\"",)
        })
        .collect::<Vec<_>>()
        .join(",");
    let window = app.get_webview_window("main").unwrap();
    let script = format!("window.OPEN_WITH_FILES = [{files}];");
    if let Err(e) = window.eval(&script) {
        eprintln!("Failed to set open files variable: {e}");
    }
}

#[command]
async fn start_server<R: tauri::Runtime>(window: Window<R>) -> Result<u16, String> {
    start(move |url| {
        // Because of the unprotected localhost port, you must verify the URL here.
        // Preferebly send back only the token, or nothing at all if you can handle everything else in Rust.
        let _ = window.emit("redirect_uri", url);
    })
    .map_err(|err| err.to_string())
}

#[tauri::command]
fn get_environment_variable(name: &str) -> String {
    std::env::var(String::from(name)).unwrap_or(String::from(""))
}

#[tauri::command]
fn get_executable_dir() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|p| p.to_path_buf()))
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// Logical size of the main window the first time the app runs. Later launches
/// restore whatever the user left behind (`tauri_plugin_window_state`), so this
/// is a starting point, not a preference. macOS has always opened at this size;
/// Windows and Linux used to open at 800x600, which is cramped for the library
/// grid and a two-page spread. It clears a 1080p work area whole.
#[cfg(desktop)]
const DEFAULT_WINDOW_SIZE: (f64, f64) = (1280.0, 800.0);

// The first-launch window size, shrunk to fit `work_area` — the monitor minus
// its taskbar/panels, in logical pixels — when the default is too big for it.
// A fixed 1280x800 hangs off the bottom of a 1366x768 laptop screen, and a
// window that opens partly off-screen can be impossible to resize back.
// `None` (no monitor reported, or one reporting an empty work area) keeps the
// default: a window that is too large stays reachable, one sized from a bogus
// zero-height screen does not.
#[cfg(desktop)]
fn default_window_size(work_area: Option<(f64, f64)>) -> (f64, f64) {
    let Some((width, height)) = work_area.filter(|(w, h)| *w > 0.0 && *h > 0.0) else {
        return DEFAULT_WINDOW_SIZE;
    };
    (
        DEFAULT_WINDOW_SIZE.0.min(width * 0.9),
        DEFAULT_WINDOW_SIZE.1.min(height * 0.9),
    )
}

/// Windows 10 renders the native shadow of an undecorated window as a 1px
/// border on the left, right and bottom edges but not the top, which reads
/// as a broken frame (tauri-apps/tauri#13134). Windows 11 (build >= 22000)
/// draws a uniform border, so only there is the shadow worth keeping.
#[cfg(all(desktop, target_os = "windows"))]
fn undecorated_shadow_is_symmetric() -> bool {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        .and_then(|key| key.get_value::<String, _>("CurrentBuild"))
        // Unknown version: keep the current (shadowed) behavior.
        .map_or(true, |build| {
            build.parse::<u32>().map_or(true, |b| b >= 22000)
        })
}

#[cfg(all(desktop, not(target_os = "windows"), not(target_os = "macos")))]
fn undecorated_shadow_is_symmetric() -> bool {
    true
}

/// Restores the main window's saved geometry on Windows, after repairing the
/// window's client area.
///
/// The main window is created hidden (`visible(false)`) with undecorated
/// shadows. While the window stays hidden, tao's `WM_NCCALCSIZE` handler is
/// never invoked again, so the client area keeps the rect Windows computed at
/// creation time from the native frame styles — shorter than intended by the
/// titlebar height. Restoring the saved size on top of that makes tao
/// compensate with the stale window-to-client offset, and the difference is
/// baked into the real client area on every launch: the window grows by
/// roughly one titlebar height per start (#6373).
///
/// A single frame re-evaluation (`SWP_FRAMECHANGED`) after creation lets
/// tao's handler measure the client area correctly; the saved geometry is
/// then replayed through the plugin's own `restore_state` against the
/// corrected rect, all while the window is still hidden.
#[cfg(all(desktop, target_os = "windows"))]
fn restore_main_window_state(window: &tauri::WebviewWindow) {
    use tauri_plugin_window_state::{StateFlags, WindowExt};

    if let Ok(hwnd) = window.hwnd() {
        // Leading `::` because this crate has its own `mod windows`.
        use ::windows::Win32::Foundation::HWND;
        use ::windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SET_WINDOW_POS_FLAGS, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE, SWP_NOZORDER,
        };
        // SAFETY: `hwnd` is the live top-level window of this webview. The
        // flags only force a nonclient-area recalculation — no move, no
        // resize, no z-order change, no activation.
        unsafe {
            if let Err(e) = SetWindowPos(
                HWND(hwnd.0),
                None,
                0,
                0,
                0,
                0,
                SET_WINDOW_POS_FLAGS(
                    SWP_FRAMECHANGED.0
                        | SWP_NOMOVE.0
                        | SWP_NOSIZE.0
                        | SWP_NOZORDER.0
                        | SWP_NOACTIVATE.0,
                ),
            ) {
                // Restoring proceeds either way; the saved geometry just comes
                // back with the pre-fix growth for this launch.
                log::error!("Failed to re-evaluate the main window frame: {e}");
            }
        }
    }
    // VISIBLE is excluded: the plugin would otherwise show the window at the
    // end of the restore — before the webview has painted its first frame,
    // which flashes the window background on dark hosts. The window is shown
    // by the frontend's `window-themed` event instead (see the listener in
    // `run`), with a timeout fallback for the case where that event never
    // arrives.
    let restore_flags = StateFlags::all() & !StateFlags::VISIBLE;
    if let Err(e) = window.restore_state(restore_flags) {
        // A failed restore leaves the main window invisible for this launch —
        // surface it at its creation-time size instead. The state file is
        // untouched, so the next launch retries the restore.
        log::error!("Failed to restore the main window state: {e}");
        let _ = window.show();
    }
}

/// Re-applies the main window's saved maximized and fullscreen state on Linux,
/// now that the window is shown.
///
/// The main window is created hidden, and the window-state plugin maximizes
/// it before showing it. On X11 a window changes those states by asking the
/// window manager with a `_NET_WM_STATE` client message, which the window
/// manager ignores while the window is still unmapped — so the window always
/// came back at its restored size, never maximized (#6657). Asked again after
/// the plugin's `show()`, the request reaches the window manager after the
/// map, as it does for a window created visible.
#[cfg(target_os = "linux")]
fn restore_main_window_maximized<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use tauri_plugin_window_state::{StateFlags, WindowExt};

    if let Err(e) = window.restore_state(StateFlags::MAXIMIZED | StateFlags::FULLSCREEN) {
        log::error!("Failed to restore the main window's maximized state: {e}");
    }
}

// Pure decision for whether the in-app updater should be hidden. Kept
// dependency-free so it can be unit tested for every platform combination.
//
// - `env_disable`: READEST_DISABLE_UPDATER is set (explicit opt-out).
// - Linux only: Tauri's updater can self-update AppImage bundles *only*, so
//   deb/rpm/pacman (`!is_appimage`) and Flatpak installs are updated by the
//   system package manager and must not show the in-app updater.
#[cfg(desktop)]
fn compute_updater_disabled(
    env_disable: bool,
    is_linux: bool,
    is_flatpak: bool,
    is_appimage: bool,
) -> bool {
    env_disable || (is_linux && (is_flatpak || !is_appimage))
}

#[cfg(desktop)]
fn updater_disabled() -> bool {
    let env_disable = std::env::var("READEST_DISABLE_UPDATER").is_ok();
    #[cfg(target_os = "linux")]
    {
        let is_flatpak =
            std::env::var("FLATPAK_ID").is_ok() || std::path::Path::new("/.flatpak-info").exists();
        let is_appimage = std::env::var("APPIMAGE").is_ok()
            || std::env::current_exe()
                .map(|path| path.to_string_lossy().contains("/tmp/.mount_"))
                .unwrap_or(false);
        compute_updater_disabled(env_disable, true, is_flatpak, is_appimage)
    }
    #[cfg(not(target_os = "linux"))]
    {
        compute_updater_disabled(env_disable, false, false, false)
    }
}

// Authoritative source of truth for the frontend `hasUpdater` capability.
// Read via IPC in `NativeAppService.init()` so the decision does not depend on
// the injected init-script global, which is not reliably visible to page
// scripts on every Linux/WebKitGTK setup (see issue #4874).
#[cfg(desktop)]
#[tauri::command]
fn is_updater_disabled() -> bool {
    updater_disabled()
}

// Record the WebView engine/version so Sentry events can be correlated with
// the WebView build. Chromium's UA-Reduction freezes the User-Agent to a stub
// on Windows WebView2 (e.g. "152.0.0.0"), so prefer the version reported by
// the runtime itself and keep the engine from the User-Agent parse. Called
// once from `NativeAppService.init()`; no-op when Sentry is disabled.
#[tauri::command]
fn set_webview_info(user_agent: String) {
    let parsed = sentry_config::parse_webview_info(&user_agent);
    let version =
        runtime_webview_version().or_else(|| parsed.as_ref().map(|(_, version)| version.clone()));
    if let (Some((engine, _)), Some(version)) = (&parsed, version) {
        sentry_config::set_webview_info(engine.clone(), version);
    }
}

#[derive(serde::Serialize)]
struct WebViewInfo {
    engine: String,
    version: String,
}

// The WebView engine/version for the About window's display. The runtime
// query is only needed on Windows, where the User-Agent is reduced to a
// stub; the other platforms keep their User-Agent-derived labels.
#[tauri::command]
fn get_webview_version() -> Option<WebViewInfo> {
    if std::env::consts::OS != "windows" {
        return None;
    }
    Some(WebViewInfo {
        engine: "WebView2".to_string(),
        version: runtime_webview_version()?,
    })
}

// `tauri::webview_version()` is wry's query. On Linux the app runs on CEF, where
// it would report the WebKitGTK version instead, and referencing it keeps the
// WebKitGTK libraries linked, which the Nix package strips so Chromium's zygote
// stays single-threaded. CEF's User-Agent carries the full Chromium version.
#[cfg(not(target_os = "linux"))]
fn runtime_webview_version() -> Option<String> {
    let version = tauri::webview_version().ok()?;
    Some(version.trim().to_string()).filter(|version| !version.is_empty())
}

#[cfg(target_os = "linux")]
fn runtime_webview_version() -> Option<String> {
    None
}

#[derive(Clone, serde::Serialize)]
#[allow(dead_code)]
struct SingleInstancePayload {
    args: Vec<String>,
    cwd: String,
}

/// The webview runtime this build drives: CEF on Linux, Wry everywhere else
/// (the `cef` feature is a no-op off Linux, see Cargo.toml). Named explicitly
/// so the app is statically dispatched on both tauri graphs: on feat/cef the
/// runtime lives in its own crate and `Builder::default()` would be the
/// type-erased `tauri::DynRuntime`.
///
/// The one Linux build that is still Wry is the webdriver test harness
/// (scripts/test-tauri.sh): tauri-plugin-webdriver drives the webview through
/// webkit2gtk there and has no CEF backend.
#[cfg(all(feature = "cef", target_os = "linux"))]
type AppRuntime = tauri_runtime_cef::CefRuntime;
#[cfg(not(all(feature = "cef", target_os = "linux")))]
type AppRuntime = tauri::Wry;

#[cfg(desktop)]
const SINGLE_INSTANCE_DBUS_ID: &str = "com.bilingify.readest";

/// reqwest falls back to ring, which offers no post-quantum key exchange, so a
/// server that accepts only X25519MLKEM768 refuses the handshake.
fn install_tls_provider() {
    // Err means a provider is already installed.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[cfg_attr(
    all(feature = "cef", target_os = "linux"),
    tauri_runtime_cef::cef_entry_point
)]
pub fn run() {
    // The CEF runtime forces X11, even on Wayland. Check before initializing
    // Tauri, which otherwise hides the missing display behind CreateWindow.
    // cef_entry_point routes helper processes away before reaching this code.
    #[cfg(all(feature = "cef", target_os = "linux"))]
    if let Err(message) = linux_display::check_display(std::env::var_os("DISPLAY").as_deref()) {
        eprintln!("{message}");
        std::process::exit(1);
    }

    #[cfg(all(feature = "cef", target_os = "linux"))]
    linux_single_instance::forward_to_running_instance(SINGLE_INSTANCE_DBUS_ID);

    // Before Sentry and the Tauri plugins: the first provider installed wins,
    // and the websocket plugin installs ring if there is none.
    install_tls_provider();

    // Initialize Sentry as early as possible so panics during startup are
    // captured. `None` DSN (unset SENTRY_DSN) => disabled, so local and fork
    // builds don't report. This client covers Rust panics and the events the
    // WebView forwards; native crashes belong to the sentry-android /
    // sentry-cocoa SDKs on mobile and go unreported on desktop, where the
    // out-of-process minidump handler is deliberately off (see the
    // `minidump_feature_is_enabled_on_no_target` test). The guard must outlive
    // the app, so it is held until `run()` returns (after the blocking
    // `.run(...)` call).
    let sentry_guard = sentry_config::sentry_dsn().map(|dsn| {
        sentry::init((
            dsn,
            sentry::ClientOptions {
                release: Some(sentry_config::sentry_release().into()),
                environment: Some(sentry_config::sentry_environment().into()),
                traces_sample_rate: 0.0,
                send_default_pii: false,
                // On Android the context integration reads `uname()` and reports
                // the OS as "Linux"; relabel it "Android" (and recover the Android
                // version from the kernel string) so events group correctly.
                before_send: Some(std::sync::Arc::new(|mut event| {
                    // Drop known-benign browser noise (e.g. View Transition
                    // skipped/aborted, ResizeObserver loop) before it is reported.
                    if event.exception.values.iter().any(|ex| {
                        ex.value
                            .as_deref()
                            .is_some_and(sentry_config::is_ignored_browser_error)
                    }) {
                        return None;
                    }
                    // Drop the contained MOBI cover panic: the `mobi` crate panics
                    // on a corrupt cover record, which extract_cover catch_unwinds
                    // (the import still succeeds), but the panic hook reports it
                    // anyway. Match our own frame so unrelated slice panics stay.
                    if event.exception.values.iter().any(|ex| {
                        ex.stacktrace.iter().any(|st| {
                            st.frames.iter().any(|f| {
                                f.function
                                    .as_deref()
                                    .is_some_and(sentry_config::is_mobi_cover_panic_frame)
                            })
                        })
                    }) {
                        return None;
                    }
                    if let Some(sentry::protocol::Context::Os(os)) = event.contexts.get_mut("os") {
                        if let Some(name) = sentry_config::corrected_os_name(
                            std::env::consts::OS,
                            os.name.as_deref(),
                        ) {
                            os.name = Some(name.to_owned());
                            if let Some(version) = os
                                .version
                                .as_deref()
                                .and_then(sentry_config::android_version_from_uname)
                            {
                                os.version = Some(version);
                            }
                        }
                    }
                    // Tag the WebView engine/version (reported by the app at
                    // startup) so crashes can be correlated with it.
                    if let Some((engine, version)) = sentry_config::webview_info() {
                        event
                            .tags
                            .insert("webview.engine".to_string(), engine.clone());
                        event
                            .tags
                            .insert("webview.version".to_string(), version.clone());
                    }
                    Some(event)
                })),
                ..Default::default()
            },
        ))
    });

    let builder = tauri::Builder::<AppRuntime>::new();

    #[cfg(all(feature = "cef", target_os = "linux"))]
    let builder = {
        // Chromium runs unsandboxed, as it always has here. The runtime's
        // default keeps the sandbox outside AppImages, but where unprivileged
        // user namespaces are restricted (Ubuntu 24.04+) that needs a
        // root-owned setuid chrome-sandbox, which only the deb installs:
        // Flatpak, Nix and unpacked builds would abort at startup instead.
        let cef =
            tauri_runtime_cef::Cef::default().sandbox(tauri_runtime_cef::SandboxPolicy::Disabled);
        // `READEST_CDP_PORT=9222` starts CEF's DevTools protocol server on that
        // port, so a debugger or test driver can attach over the Chrome DevTools
        // Protocol on 127.0.0.1 (see docs/testing.md). The runtime refuses a
        // `--remote-debugging-port` switch it was not asked for, so this is the
        // only way in.
        let cef = match std::env::var("READEST_CDP_PORT").map(|port| port.parse::<u16>()) {
            Ok(Ok(port)) => cef.remote_debugging(tauri_runtime_cef::RemoteDebugging::Port {
                port,
                allowed_origins: Vec::new(),
            }),
            _ => cef,
        };
        builder
            .runtime(cef)
            .on_page_load(cef_local_network::allow_for_app_page)
    };

    let builder = builder
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .level_for("tracing", log::LevelFilter::Warn)
                .level_for("tantivy", log::LevelFilter::Warn)
                .build(),
        )
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_oauth::init())
        .invoke_handler(tauri::generate_handler![
            start_server,
            download_file,
            cancel_download,
            upload_file,
            get_environment_variable,
            get_executable_dir,
            #[cfg(desktop)]
            file_reveal::reveal_item_in_dir,
            set_webview_info,
            get_webview_version,
            #[cfg(desktop)]
            is_updater_disabled,
            allow_paths_in_scopes,
            cover_thumbnail::optimize_cover_thumbnails,
            #[cfg(target_os = "windows")]
            windows::get_explorer_thumbnails_enabled,
            #[cfg(target_os = "windows")]
            windows::set_explorer_thumbnails_enabled,
            #[cfg(target_os = "windows")]
            windows::tray::get_tray_settings,
            #[cfg(target_os = "windows")]
            windows::tray::set_tray_settings,
            #[cfg(target_os = "windows")]
            windows::tray::set_tray_labels,
            #[cfg(target_os = "windows")]
            windows::tray::closes_to_tray,
            dir_scanner::read_dir,
            atomic_write::write_file_atomic,
            backup_zip::write_backup_zip,
            tts_pack::tts_write_pack,
            backup_zip::extract_backup_zip,
            epub_parser::parse_epub_metadata,
            epub_parser::extract_epub_cover_full,
            epub_parser::parse_epub_full,
            comic_parser::get_comic_page_sizes,
            mobi_parser::parse_mobi_metadata,
            mobi_parser::extract_mobi_cover_full,
            pdf_parser::parse_pdf_metadata,
            pdf_parser::render_pdf_cover,
            #[cfg(target_os = "macos")]
            macos::safari_auth::auth_with_safari,
            #[cfg(target_os = "macos")]
            macos::apple_auth::start_apple_sign_in,
            #[cfg(target_os = "macos")]
            macos::traffic_light::set_traffic_lights,
            #[cfg(target_os = "macos")]
            macos::traffic_light::set_window_title,
            #[cfg(target_os = "macos")]
            macos::system_dictionary::show_lookup_popover,
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
            discord_rpc::update_book_presence,
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
            discord_rpc::clear_book_presence,
            clip_url::clip_url,
            web_browser::open_web_browser,
            browser_fetch::fetch_web_browser_resource,
            media_proxy::get_media_proxy_base,
            media_proxy::get_media_file_url,
            web_browser::set_web_browser_status,
            web_browser::extract_web_browser_archive,
            localsend::commands::localsend_start,
            localsend::commands::localsend_stop,
            localsend::commands::localsend_get_status,
            localsend::commands::localsend_list_devices,
            localsend::commands::localsend_announce,
            localsend::commands::localsend_set_discoverable,
            localsend::commands::localsend_is_alive,
            localsend::commands::localsend_respond,
            localsend::commands::localsend_cancel_receive,
            localsend::commands::localsend_send_files,
            localsend::commands::localsend_cancel_send,
            #[cfg(desktop)]
            spawn_fresh_browser::spawn_fresh_browser,
            nightly_update::verify_update_signature,
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
            nightly_update::install_nightly_update,
            neutts::neutts_status,
            neutts::neutts_install,
            neutts::neutts_uninstall,
            neutts::neutts_synthesize,
            neutts::neutts_unload,
        ])
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sharekit::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_device_info::init())
        .plugin(tauri_plugin_turso::init())
        .plugin(tauri_plugin_native_bridge::init())
        .plugin(tauri_plugin_native_tts::init())
        .plugin(tauri_plugin_webview_upgrade::init())
        // Serves local file byte-ranges to `RemoteFile` via `?path=&start=&end=`
        // (range-in-URL, not a `Range` header) so Android's WebView doesn't
        // re-apply the offset. Scope-gated by `asset_protocol_scope`.
        .register_asynchronous_uri_scheme_protocol(range_file::SCHEME, range_file::handle)
        .register_asynchronous_uri_scheme_protocol(font_preview::SCHEME, font_preview::handle);

    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_single_instance::Builder::new()
            .callback(move |app, argv, cwd| {
                // Closed to the tray or started in it (#8727): a relaunch
                // brings it back.
                #[cfg(windows)]
                windows::tray::show_hidden_main(app);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                }
                let files = get_files_from_argv(argv.clone());
                if !files.is_empty() {
                    allow_file_in_scopes(app, files.clone());
                }
                app.emit("single-instance", SingleInstancePayload { args: argv, cwd })
                    .unwrap();
            })
            .dbus_id(SINGLE_INSTANCE_DBUS_ID.to_owned())
            .build(),
    );

    let builder = builder.plugin(tauri_plugin_deep_link::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    // Strip invalid geometry from the saved window state before the
    // window-state plugin loads it, so a bad `.window-state.json` (e.g. the
    // Windows minimized `-32000` sentinel) can't crash WebView2 on launch.
    // See https://github.com/readest/readest/issues/4398.
    #[cfg(desktop)]
    let builder = builder.plugin(window_state::init());

    // The in-app browser window gets a new `browser-N` label on every open;
    // pool them under one state key so it reopens where it was last closed.
    // Reader windows are saved per book (see `window_state::window_state_label`).
    #[cfg(desktop)]
    let window_state = tauri_plugin_window_state::Builder::default();
    #[cfg(desktop)]
    let window_state = window_state.map_label(window_state::window_state_label);
    // The main window restores its saved geometry manually on Windows (see
    // `restore_main_window_state`): restoring into the freshly created hidden
    // window bakes the stale creation-time client area into the saved size,
    // growing the window on every launch (#6373).
    #[cfg(all(desktop, windows))]
    let window_state = window_state.skip_initial_state("main");
    #[cfg(desktop)]
    let builder = builder.plugin(window_state.build());
    #[cfg(desktop)]
    let builder = builder.plugin(window_state::last_reader());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(macos::traffic_light::init());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(macos::window::init());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(macos::safari_auth::init());

    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_sign_in_with_apple::init());

    #[cfg(any(target_os = "ios", target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_haptics::init());

    #[cfg(any(target_os = "ios", target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_biometric::init());

    #[cfg(feature = "webdriver")]
    let builder = builder.plugin(tauri_plugin_webdriver::init());

    let builder = match sentry_guard.as_ref() {
        Some(client) => builder.plugin(tauri_plugin_sentry::init(client)),
        None => builder,
    };

    #[cfg(windows)]
    let builder = builder.on_window_event(windows::tray::on_window_event);

    #[cfg(windows)]
    let builder = builder.plugin(
        tauri::plugin::Builder::<_, ()>::new("zoom-guard")
            .js_init_script_on_all_frames(include_str!("windows/zoom_guard.js"))
            .build(),
    );

    #[cfg(all(target_os = "android", not(dev)))]
    let context = tauri::tauri_build_context!();
    #[cfg(not(all(target_os = "android", not(dev))))]
    let context = tauri::generate_context!();

    builder
        .setup(|#[allow(unused_variables)] app| {
            // When running with the webdriver feature (E2E/integration tests),
            // grant all default permissions to remote URLs (http://127.0.0.1:*)
            // so that Vitest browser-mode tests can call plugin commands.
            #[cfg(feature = "webdriver")]
            {
                use tauri::Manager;
                app.add_capability(include_str!("../capabilities-extra/webdriver.json"))?;
            }
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
            {
                use std::sync::{Arc, Mutex};
                let discord_client = Arc::new(Mutex::new(discord_rpc::DiscordRpcClient::new()));
                app.manage(discord_client);
            }
            app.manage(localsend::LocalSendState::default());

            #[cfg(windows)]
            let start_in_tray = windows::tray::init(app.handle());

            #[cfg(desktop)]
            {
                let files = get_files_from_argv(std::env::args().collect());
                if !files.is_empty() {
                    let app_handle = app.handle().clone();
                    allow_file_in_scopes(&app_handle, files.clone());
                    app.listen("window-ready", move |_| {
                        println!("Window is ready, proceeding to handle files.");
                        set_window_open_with_files(&app_handle, files.clone());
                    });
                }
            }

            #[cfg(desktop)]
            {
                allow_dir_in_scopes(app.handle(), &PathBuf::from(get_executable_dir()));
            }

            #[cfg(target_os = "android")]
            register_select_directory_callback(app.handle(), move |app, path| {
                allow_dir_in_scopes(app, path);
            });

            #[cfg(any(target_os = "windows", target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }

            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_cli::init())?;
            }

            // Check for e-ink device on Android before building the window
            #[cfg(target_os = "android")]
            let is_eink = android::is_eink_device();
            #[cfg(not(target_os = "android"))]
            let is_eink = false;

            #[cfg(desktop)]
            let cli_access = true;
            #[cfg(not(desktop))]
            let cli_access = false;

            #[cfg(target_os = "linux")]
            let is_appimage = std::env::var("APPIMAGE").is_ok()
                || std::env::current_exe()
                    .map(|path| path.to_string_lossy().contains("/tmp/.mount_"))
                    .unwrap_or(false);
            #[cfg(not(target_os = "linux"))]
            let is_appimage = false;

            // The in-app updater is hidden for installs it can't actually update
            // (Linux deb/rpm/pacman and Flatpak) and when READEST_DISABLE_UPDATER
            // is set. This mirrors the `is_updater_disabled` command that
            // `NativeAppService.init()` reads authoritatively; the injected global
            // below is only a best-effort fast path.
            #[cfg(desktop)]
            let updater_disabled = updater_disabled();
            #[cfg(not(desktop))]
            let updater_disabled = false;

            // One id per app run. The OS keeps re-delivering the URL the app was
            // launched with — Android re-reads the sticky `activity.intent`
            // every time it recreates the Activity, iOS reloads the document
            // when WebKit recycles the WebContent process, and the deep-link
            // plugin never clears its stored URL (#6104). The webview's
            // consume-once marker therefore has to outlive the document but
            // still expire on a real relaunch, so it keys off this.
            let app_run_id = format!(
                "{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0)
            );

            let init_script = format!(
                r#"
                    window.__READEST_APP_RUN_ID__ = "{app_run_id}";
                    if ({is_eink}) {{
                        window.__READEST_IS_EINK = true;
                        // The settings, which may turn this off, load after the first paint.
                        // Android also runs this script in the books' frames.
                        if (window === window.top) {{
                            document.documentElement.setAttribute('data-eink', 'true');
                            // Until notifyLaunchReady: MainActivity's loading dots show behind the page.
                            document.documentElement.setAttribute('data-launching', '');
                        }}
                    }}
                    if ({cli_access}) window.__READEST_CLI_ACCESS = true;
                    if ({is_appimage}) window.__READEST_IS_APPIMAGE = true;
                    if ({updater_disabled}) window.__READEST_UPDATER_DISABLED = true;
                    window.addEventListener('DOMContentLoaded', function() {{
                        document.documentElement.classList.add('edge-to-edge');
                        const isTauriLocal = window.location.protocol === 'tauri:' ||
                                            window.location.protocol === 'about:' ||
                                            window.location.hostname === 'tauri.localhost';
                        const needsSafeArea = !isTauriLocal;
                        if (needsSafeArea && !document.getElementById('safe-area-style')) {{
                            const style = document.createElement('style');
                            style.id = 'safe-area-style';
                            style.textContent = `
                                body {{
                                    padding-top: env(safe-area-inset-top) !important;
                                    padding-bottom: env(safe-area-inset-bottom) !important;
                                    padding-left: env(safe-area-inset-left) !important;
                                    padding-right: env(safe-area-inset-right) !important;
                                }}
                            `;
                            document.head.appendChild(style);
                        }}
                    }});
                "#,
                app_run_id = app_run_id,
                is_eink = is_eink,
                cli_access = cli_access,
                is_appimage = is_appimage,
                updater_disabled = updater_disabled
            );

            let app_handle = app.handle().clone();
            let win_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .initialization_script(&init_script)
                .on_navigation(move |url| {
                    if url.scheme() == "alipays" || url.scheme() == "alipay" {
                        let url_str = url.as_str().to_string();
                        #[cfg(target_os = "android")]
                        {
                            let handle = app_handle.clone();
                            tauri::async_runtime::spawn(async move {
                                match handle
                                    .native_bridge()
                                    .open_external_url(OpenExternalUrlRequest { url: url_str })
                                {
                                    Ok(result) => println!("Result: {:?}", result),
                                    Err(e) => eprintln!("Error: {:?}", e),
                                }
                            });
                        }
                        #[cfg(not(target_os = "android"))]
                        {
                            let _ = app_handle.opener().open_url(url_str, None::<&str>);
                        }
                        return false;
                    }
                    true
                });

            // On Android, MainActivity picks this colour (LaunchTheme.kt).
            #[cfg(not(target_os = "android"))]
            let win_builder =
                win_builder.background_color(tauri::window::Color(50, 49, 48, 255));

            #[cfg(desktop)]
            let win_builder = {
                let work_area = app.primary_monitor().ok().flatten().map(|monitor| {
                    let size = monitor
                        .work_area()
                        .size
                        .to_logical::<f64>(monitor.scale_factor());
                    (size.width, size.height)
                });
                let (width, height) = default_window_size(work_area);
                win_builder.inner_size(width, height).resizable(true)
            };

            // The overlay title bar draws its title over the app's own header,
            // so `macos::window::init()` hides the title text and the window
            // can carry a real name for the Window menu and VoiceOver.
            #[cfg(target_os = "macos")]
            let win_builder = win_builder
                .decorations(true)
                .title_bar_style(TitleBarStyle::Overlay)
                .title("Readest");

            #[cfg(all(not(target_os = "macos"), desktop))]
            let win_builder = {
                let mut builder = win_builder
                    .decorations(false)
                    .visible(false)
                    .shadow(undecorated_shadow_is_symmetric())
                    .title("Readest");

                #[cfg(target_os = "windows")]
                {
                    builder = builder
                        .transparent(false)
                        .scroll_bar_style(ScrollBarStyle::FluentOverlay)
                        // Touchpad pinches, see windows/zoom_guard.js.
                        .zoom_hotkeys_enabled(true);
                }
                #[cfg(target_os = "linux")]
                {
                    // Keep the window opaque on Linux. A transparent WebKitGTK
                    // window (previously used to draw rounded corners, #1982)
                    // composites as fully transparent whenever its web process is
                    // too busy to repaint damaged regions (e.g. during a library
                    // backup), so the app "turns invisible" on any interaction
                    // (#3682). An opaque window instead retains its last painted
                    // frame, at the cost of square corners.
                    builder = builder.transparent(false);
                }

                builder
            };

            #[cfg(not(target_os = "macos"))]
            {
                let _main_window = win_builder.build().unwrap();
                #[cfg(windows)]
                restore_main_window_state(&_main_window);
                #[cfg(target_os = "linux")]
                restore_main_window_maximized(&_main_window);
                // The window is created hidden and the state-restore show is
                // suppressed (see restore_main_window_state): the frontend
                // signals once the theme is applied — WebView2 has painted
                // the themed page — and only then is the window mapped, so
                // the user never sees the pre-theme background. The timeout
                // covers a wedged frontend by surfacing the window at its
                // fallback background (the pre-fix behavior) instead of
                // nothing. Non-Windows platforms keep their existing
                // show-at-restore behavior.
                #[cfg(windows)]
                {
                    use std::sync::atomic::{AtomicBool, Ordering};
                    use std::sync::Arc;
                    // Starting in the tray counts as shown, so neither the
                    // event nor the timeout maps the window (#8727).
                    let theme_shown = Arc::new(AtomicBool::new(start_in_tray));
                    if let Some(theme_window) = app.get_webview_window("main") {
                        {
                            let theme_shown = Arc::clone(&theme_shown);
                            let theme_window = theme_window.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(30));
                                if !theme_shown.swap(true, Ordering::SeqCst) {
                                    log::warn!("window-themed event timed out; showing the main window at its fallback background");
                                    let _ = theme_window.show();
                                    let _ = theme_window.set_focus();
                                }
                            });
                        }
                        let theme_shown_for_listen = Arc::clone(&theme_shown);
                        let theme_window_for_listen = theme_window.clone();
                        app.listen("window-themed", move |_| {
                            if !theme_shown_for_listen.swap(true, Ordering::SeqCst) {
                                let _ = theme_window_for_listen.show();
                                let _ = theme_window_for_listen.set_focus();
                            }
                        });
                    }
                }
            }
            // let win = win_builder.build().unwrap();
            // win.open_devtools();

            #[cfg(target_os = "macos")]
            {
                let window = win_builder.build().unwrap();
                // On macOS, closing a window (via Cmd+W or the red traffic light)
                // should not quit the app — only Cmd+Q should — and normally hides
                // instead of minimizing (#5240): the app keeps running in the dock
                // and the window is restored when the user reopens the app from the
                // dock. On Tahoe the hide is defensive against the `orderOut:`
                // phantom-window regression (#4875); see
                // `macos::window::hide_main_window` for the fullscreen-failure
                // fallback.
                let window_for_close = window.clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        macos::window::hide_main_window(&window_for_close);
                    }
                    // Safety net for JS-side `show()` callers (e.g.
                    // `ensureMainLibraryWindow` in src/utils/nav.ts re-shows a hidden
                    // main window from a reader window without a dock Reopen): the
                    // window can only become key after it is back on screen, so any
                    // pending defensively-zeroed frame must be restored by now.
                    tauri::WindowEvent::Focused(true) => {
                        macos::window::restore_main_window_frame(&window_for_close);
                    }
                    _ => {}
                });
            }

            #[cfg(target_os = "macos")]
            macos::menu::setup_macos_menu(app.handle())?;

            app.handle().emit("window-ready", ()).unwrap();

            Ok(())
        })
        .build(context)
        .expect("error while running tauri application")
        .run(
            #[allow(unused_variables)]
            |app_handle, event| {
                #[cfg(target_os = "macos")]
                match event {
                    tauri::RunEvent::Opened { urls } => {
                        let files = urls
                            .into_iter()
                            .filter_map(|url| url.to_file_path().ok())
                            .collect::<Vec<_>>();

                        let app_handler_clone = app_handle.clone();
                        allow_file_in_scopes(app_handle, files.clone());
                        app_handle.listen("window-ready", move |_| {
                            println!("Window is ready, proceeding to handle files.");
                            set_window_open_with_files(&app_handler_clone, files.clone());
                        });
                    }
                    // When the user reopens the app from the dock after closing all
                    // windows, re-show the main window instead of leaving the dock
                    // icon inert.
                    tauri::RunEvent::Reopen {
                        has_visible_windows: false,
                        ..
                    } => {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            // Undo a pending Tahoe defensive hide (zeroed frame) before
                            // showing so the window reappears at its real position and
                            // size. No-op when the window was hidden plainly.
                            macos::window::restore_main_window_frame(&window);
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.unminimize();
                        }
                    }
                    // A programmatic exit emits ExitRequested before the window-state
                    // plugin performs its final save. Restore any zeroed frame while
                    // the window is still hidden so live geometry remains valid.
                    tauri::RunEvent::ExitRequested { .. } => {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            macos::window::restore_main_window_frame(&window);
                        }
                    }
                    _ => {}
                }
            },
        );
}

#[cfg(all(test, desktop))]
mod tests {
    use super::{
        compute_updater_disabled, default_window_size, install_tls_provider, DEFAULT_WINDOW_SIZE,
    };

    #[test]
    fn https_requests_offer_post_quantum_key_exchange() {
        use std::io::Read;

        // A process has one provider and LocalSend's tests may install ring
        // first, so check in a process of our own.
        const CHILD: &str = "READEST_TEST_TLS_PROVIDER";
        if std::env::var_os(CHILD).is_none() {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "tests::https_requests_offer_post_quantum_key_exchange",
                ])
                .env(CHILD, "1")
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(stdout.contains("1 passed"), "{stdout}");
            return;
        }

        install_tls_provider();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut header = [0; 5];
            stream.read_exact(&mut header).unwrap();
            let mut hello = vec![0; u16::from_be_bytes([header[3], header[4]]) as usize];
            stream.read_exact(&mut hello).unwrap();
            hello
        });
        // The server hangs up after the ClientHello, so the request itself fails.
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let _ = tauri::async_runtime::block_on(client.get(url).send());
        // An X25519MLKEM768 key share: group 0x11ec, 1216 bytes long.
        let key_share = [0x11, 0xec, 0x04, 0xc0];
        assert!(server
            .join()
            .unwrap()
            .windows(4)
            .any(|bytes| bytes == key_share));
    }

    #[test]
    fn monitor_with_room_keeps_the_shipped_default() {
        // 1080p minus a taskbar is the everyday case, and the default is picked
        // to fit it whole; anything larger fits too.
        assert_eq!(
            default_window_size(Some((1920.0, 1040.0))),
            DEFAULT_WINDOW_SIZE
        );
        assert_eq!(
            default_window_size(Some((2560.0, 1400.0))),
            DEFAULT_WINDOW_SIZE
        );
    }

    #[test]
    fn small_laptop_screen_shrinks_the_window() {
        // 1366x768 is the screen the old 800x600 default was sized for, and the
        // one a fixed 1280x800 would hang off the bottom of.
        let (width, height) = default_window_size(Some((1366.0, 728.0)));
        assert!((width - 1229.4).abs() < 0.01, "width {width}");
        assert!((height - 655.2).abs() < 0.01, "height {height}");
    }

    #[test]
    fn unknown_or_empty_work_area_falls_back_to_the_default() {
        // No monitor reported, or one reporting nothing usable (a display that
        // is off, or a compositor that has not laid out the screen yet).
        assert_eq!(default_window_size(None), DEFAULT_WINDOW_SIZE);
        assert_eq!(default_window_size(Some((0.0, 0.0))), DEFAULT_WINDOW_SIZE);
    }

    #[test]
    fn env_opt_out_disables_on_any_desktop() {
        // READEST_DISABLE_UPDATER is an explicit opt-out on every desktop OS.
        assert!(compute_updater_disabled(true, false, false, false));
        assert!(compute_updater_disabled(true, true, false, true));
    }

    #[test]
    fn linux_system_package_install_is_disabled() {
        // deb/rpm/pacman installs are not AppImage and not Flatpak. Tauri's
        // Linux updater can't self-update them, so the in-app updater is hidden.
        assert!(compute_updater_disabled(false, true, false, false));
    }

    #[test]
    fn linux_flatpak_is_disabled() {
        assert!(compute_updater_disabled(false, true, true, false));
    }

    #[test]
    fn linux_appimage_keeps_updater() {
        // AppImage is the one Linux bundle Tauri can self-update.
        assert!(!compute_updater_disabled(false, true, false, true));
    }

    #[test]
    fn non_linux_desktop_keeps_updater_without_opt_out() {
        // macOS / Windows: the flatpak/appimage clause must not apply, so the
        // updater stays enabled unless the env opt-out is set.
        assert!(!compute_updater_disabled(false, false, false, false));
    }
}
