//! The notification area icon, close to tray and launch at sign-in (#8727).
//!
//! The preferences sit in the registry beside `ExplorerThumbnails`, not in
//! settings.json: they are needed at launch, before any page loads, so that
//! the icon is there by the time the main window would be shown and a quiet
//! start can keep that window hidden.

use std::{
    io,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Runtime, Window, WindowEvent,
};
use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_WRITE},
    RegKey,
};

const PREFERENCE_KEY: &str = r"Software\Readest";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Where Task Manager's Startup apps page records an app turned off there.
const STARTUP_APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
/// The Run value Tauri's uninstaller deletes (its product name).
const RUN_VALUE: &str = "Readest";
/// Marks a launch from the Run value; declared in tauri.conf.json's CLI args.
const AUTOSTART_ARG: &str = "--autostart";
const TRAY_ID: &str = "readest";
const SHOW_ID: &str = "tray-show";
const QUIT_ID: &str = "tray-quit";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySettings {
    pub tray_icon: bool,
    pub close_to_tray: bool,
    pub launch_at_sign_in: bool,
    pub start_in_tray: bool,
}

pub struct TrayState {
    settings: Mutex<TraySettings>,
    /// Show and Quit, in the UI language once a page has sent them.
    labels: Mutex<[String; 2]>,
    /// Set by Quit, so the main window closes instead of hiding.
    quitting: AtomicBool,
    /// The main window was closed to the tray or started there. A main window
    /// still waiting for its theme at launch is hidden too, and stays so.
    hidden: AtomicBool,
}

/// Sets up the tray at launch. Returns whether the main window stays hidden:
/// launched at sign-in with Start in Tray on, and the icon there to bring it
/// back.
pub fn init<R: Runtime>(app: &AppHandle<R>) -> bool {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let settings = read_settings(&user).unwrap_or_else(|e| {
        log::error!("Failed to read the tray settings: {e}");
        TraySettings::default()
    });
    app.manage(TrayState {
        settings: Mutex::new(settings),
        labels: Mutex::new(["Show Readest".into(), "Quit Readest".into()]),
        quitting: AtomicBool::new(false),
        hidden: AtomicBool::new(false),
    });
    // Once for the app: Tauri keeps a tray's menu handler after the tray is
    // removed, so one set on each new icon would run again per re-creation.
    app.on_menu_event(|app, event| match event.id().as_ref() {
        SHOW_ID => show_app(app),
        QUIT_ID => quit(app),
        _ => {}
    });
    if settings.launch_at_sign_in {
        // Uninstalling before an interactive reinstall deletes it.
        if let Err(e) = std::env::current_exe().and_then(|exe| ensure_run_value(&user, &exe)) {
            log::error!("Failed to update the sign-in launch: {e}");
        }
    }
    let tray_shown = settings.tray_icon
        && create_tray(app)
            .inspect_err(|e| log::error!("Failed to create the tray icon: {e}"))
            .is_ok();
    let start_hidden =
        tray_shown && settings.start_in_tray && std::env::args().any(|arg| arg == AUTOSTART_ARG);
    app.state::<TrayState>()
        .hidden
        .store(start_hidden, Ordering::SeqCst);
    start_hidden
}

/// Hides the main window instead of closing it while it closes to the tray.
/// Set on the builder, so a main window recreated from a reader window gets
/// it too.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && main_closes_to_tray(window.app_handle()) {
            api.prevent_close();
            let _ = window.hide();
            window
                .state::<TrayState>()
                .hidden
                .store(true, Ordering::SeqCst);
        }
    }
}

fn main_closes_to_tray<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<TrayState>();
    let settings = *state.settings.lock().unwrap();
    settings.tray_icon
        && settings.close_to_tray
        && !state.quitting.load(Ordering::SeqCst)
        && app.tray_by_id(TRAY_ID).is_some()
}

/// Whether the main window hides when closed, so its page keeps the open
/// book instead of closing it.
#[tauri::command]
pub fn closes_to_tray<R: Runtime>(app: AppHandle<R>) -> bool {
    main_closes_to_tray(&app)
}

/// Shows the main window if it was closed to the tray or started there, and
/// leaves one still waiting for its theme at launch to show itself.
pub fn show_hidden_main<R: Runtime>(app: &AppHandle<R>) {
    let hidden = app
        .try_state::<TrayState>()
        .is_some_and(|state| state.hidden.swap(false, Ordering::SeqCst));
    if let Some(window) = app.get_webview_window("main").filter(|_| hidden) {
        let _ = window.show();
    }
}

#[tauri::command]
pub fn get_tray_settings() -> Result<TraySettings, String> {
    read_settings(&RegKey::predef(HKEY_CURRENT_USER)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_tray_settings<R: Runtime>(
    app: AppHandle<R>,
    settings: TraySettings,
) -> Result<(), String> {
    if settings.tray_icon {
        create_tray(&app).map_err(|e| e.to_string())?;
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    write_settings(&RegKey::predef(HKEY_CURRENT_USER), &settings, &exe)
        .map_err(|e| e.to_string())?;
    *app.state::<TrayState>().settings.lock().unwrap() = settings;
    if !settings.tray_icon && app.remove_tray_by_id(TRAY_ID).is_some() {
        // Without the icon, a main window closed to the tray has no way back.
        show_hidden_main(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn set_tray_labels<R: Runtime>(
    app: AppHandle<R>,
    show: String,
    quit: String,
) -> Result<(), String> {
    let labels = [show, quit];
    {
        let state = app.state::<TrayState>();
        let mut current = state.labels.lock().unwrap();
        if *current == labels {
            return Ok(());
        }
        current.clone_from(&labels);
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let menu = build_menu(&app, &labels).map_err(|e| e.to_string())?;
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn create_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }
    let labels = app.state::<TrayState>().labels.lock().unwrap().clone();
    let menu = build_menu(app, &labels)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Readest")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_app(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    [show, quit]: &[String; 2],
) -> tauri::Result<Menu<R>> {
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, SHOW_ID, show, true, None::<&str>)?,
            &MenuItem::with_id(app, QUIT_ID, quit, true, None::<&str>)?,
        ],
    )
}

fn show_app<R: Runtime>(app: &AppHandle<R>) {
    // The library, or a reader window if the library was closed for good.
    let window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next());
    if let Some(window) = window {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    app.state::<TrayState>()
        .hidden
        .store(false, Ordering::SeqCst);
}

/// Closes every window as its own close button would, so open books are saved
/// first; the app exits when the last one is gone.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    log::info!("Quit from the tray menu");
    app.state::<TrayState>()
        .quitting
        .store(true, Ordering::SeqCst);
    for window in app.webview_windows().into_values() {
        let _ = window.close();
    }
}

fn run_command(exe: &Path) -> String {
    format!("\"{}\" {AUTOSTART_ARG}", exe.display())
}

fn read_flag(key: &RegKey, name: &str) -> io::Result<bool> {
    match key.get_value::<u32, _>(name) {
        Ok(value) => Ok(value == 1),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn read_settings(user: &RegKey) -> io::Result<TraySettings> {
    let key = match user.open_subkey(PREFERENCE_KEY) {
        Ok(key) => key,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(TraySettings::default()),
        Err(e) => return Err(e),
    };
    Ok(TraySettings {
        tray_icon: read_flag(&key, "TrayIcon")?,
        close_to_tray: read_flag(&key, "CloseToTray")?,
        // Off too when the user turned Readest off in Task Manager.
        launch_at_sign_in: read_flag(&key, "LaunchAtSignIn")? && !startup_disabled(user)?,
        start_in_tray: read_flag(&key, "StartInTray")?,
    })
}

fn startup_disabled(user: &RegKey) -> io::Result<bool> {
    match user
        .open_subkey(STARTUP_APPROVED_KEY)
        .and_then(|key| key.get_raw_value(RUN_VALUE))
    {
        // The first byte is even (02, 06) when enabled, odd (03, 07) when not.
        Ok(value) => Ok(value.bytes.first().is_some_and(|byte| byte & 1 == 1)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn write_settings(user: &RegKey, settings: &TraySettings, exe: &Path) -> io::Result<()> {
    // The sign-in launch first: if security software blocks the Run key, the
    // switches stay as they were saved.
    if settings.launch_at_sign_in {
        ensure_run_value(user, exe)?;
    } else {
        delete_value(&user.create_subkey(RUN_KEY)?.0, RUN_VALUE)?;
    }
    // Turning it on here also undoes turning it off in Task Manager.
    match user.open_subkey_with_flags(STARTUP_APPROVED_KEY, KEY_WRITE) {
        Ok(approved) => delete_value(&approved, RUN_VALUE)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let (key, _) = user.create_subkey(PREFERENCE_KEY)?;
    for (name, value) in [
        ("TrayIcon", settings.tray_icon),
        ("CloseToTray", settings.close_to_tray),
        ("LaunchAtSignIn", settings.launch_at_sign_in),
        ("StartInTray", settings.start_in_tray),
    ] {
        key.set_value(name, &u32::from(value))?;
    }
    Ok(())
}

/// Writes the sign-in launch only when there is none, so a dev or portable
/// copy run once doesn't take it over from the installed app.
fn ensure_run_value(user: &RegKey, exe: &Path) -> io::Result<()> {
    let (run, _) = user.create_subkey(RUN_KEY)?;
    match run.get_raw_value(RUN_VALUE) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            run.set_value(RUN_VALUE, &run_command(exe))
        }
        result => result.map(|_| ()),
    }
}

fn delete_value(key: &RegKey, name: &str) -> io::Result<()> {
    match key.delete_value(name) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use winreg::{enums::REG_BINARY, RegValue};

    /// A throwaway stand-in for HKCU, deleted when dropped.
    struct User {
        path: String,
        key: RegKey,
    }

    impl User {
        fn new() -> Self {
            static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
            let path = format!(
                r"Software\ReadestTrayTests\{}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            );
            let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
                .create_subkey(&path)
                .unwrap();
            Self { path, key }
        }

        fn run_value(&self) -> Option<String> {
            self.key
                .open_subkey(RUN_KEY)
                .and_then(|key| key.get_value(RUN_VALUE))
                .ok()
        }

        fn task_manager(&self, first_byte: u8) {
            let mut bytes = vec![0; 12];
            bytes[0] = first_byte;
            self.key
                .create_subkey(STARTUP_APPROVED_KEY)
                .unwrap()
                .0
                .set_raw_value(
                    RUN_VALUE,
                    &RegValue {
                        bytes,
                        vtype: REG_BINARY,
                    },
                )
                .unwrap();
        }
    }

    impl Drop for User {
        fn drop(&mut self) {
            RegKey::predef(HKEY_CURRENT_USER)
                .delete_subkey_all(&self.path)
                .unwrap();
        }
    }

    const EXE: &str = r"C:\Program Files\Readest\readest.exe";
    const ALL_ON: TraySettings = TraySettings {
        tray_icon: true,
        close_to_tray: true,
        launch_at_sign_in: true,
        start_in_tray: true,
    };

    #[test]
    fn everything_is_off_until_turned_on_and_reading_writes_nothing() {
        let user = User::new();
        assert_eq!(read_settings(&user.key).unwrap(), TraySettings::default());
        assert!(user.key.open_subkey(PREFERENCE_KEY).is_err());
        assert!(user.key.open_subkey(RUN_KEY).is_err());
    }

    #[test]
    fn each_setting_reads_back_on_its_own() {
        let user = User::new();
        for settings in [
            TraySettings {
                tray_icon: true,
                ..Default::default()
            },
            TraySettings {
                close_to_tray: true,
                ..Default::default()
            },
            TraySettings {
                launch_at_sign_in: true,
                ..Default::default()
            },
            TraySettings {
                start_in_tray: true,
                ..Default::default()
            },
            ALL_ON,
        ] {
            write_settings(&user.key, &settings, Path::new(EXE)).unwrap();
            assert_eq!(read_settings(&user.key).unwrap(), settings);
        }
    }

    #[test]
    fn launch_at_sign_in_writes_the_run_value_with_the_autostart_flag() {
        let user = User::new();
        write_settings(&user.key, &ALL_ON, Path::new(EXE)).unwrap();
        assert_eq!(
            user.run_value().as_deref(),
            Some(r#""C:\Program Files\Readest\readest.exe" --autostart"#)
        );

        write_settings(&user.key, &TraySettings::default(), Path::new(EXE)).unwrap();
        assert_eq!(user.run_value(), None);
        // Turning it off twice finds nothing to delete.
        write_settings(&user.key, &TraySettings::default(), Path::new(EXE)).unwrap();
    }

    #[test]
    fn turned_off_in_task_manager_reads_as_off_until_turned_on_again() {
        let user = User::new();
        write_settings(&user.key, &ALL_ON, Path::new(EXE)).unwrap();
        user.task_manager(0x02);
        assert!(read_settings(&user.key).unwrap().launch_at_sign_in);
        user.task_manager(0x03);
        assert!(!read_settings(&user.key).unwrap().launch_at_sign_in);

        write_settings(&user.key, &ALL_ON, Path::new(EXE)).unwrap();
        assert!(read_settings(&user.key).unwrap().launch_at_sign_in);
        assert!(user.run_value().is_some());
    }

    #[test]
    fn another_copy_leaves_the_sign_in_launch_it_finds() {
        let user = User::new();
        let dev = Path::new(r"C:\dev\readest\target\debug\readest.exe");
        write_settings(&user.key, &ALL_ON, Path::new(EXE)).unwrap();
        // A dev or portable copy launched once, saving any switch.
        ensure_run_value(&user.key, dev).unwrap();
        write_settings(
            &user.key,
            &TraySettings {
                close_to_tray: false,
                ..ALL_ON
            },
            dev,
        )
        .unwrap();
        assert_eq!(
            user.run_value().as_deref(),
            Some(r#""C:\Program Files\Readest\readest.exe" --autostart"#)
        );

        // Deleted by uninstalling before a reinstall, then put back at launch.
        delete_value(
            &user.key.open_subkey_with_flags(RUN_KEY, KEY_WRITE).unwrap(),
            RUN_VALUE,
        )
        .unwrap();
        ensure_run_value(&user.key, Path::new(EXE)).unwrap();
        assert_eq!(
            user.run_value().as_deref(),
            Some(r#""C:\Program Files\Readest\readest.exe" --autostart"#)
        );
    }
}
