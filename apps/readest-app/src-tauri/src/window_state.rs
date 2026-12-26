//! Defensive sanitizer for the `.window-state.json` file written by
//! `tauri-plugin-window-state`.
//!
//! On Windows a minimized window reports its position as `(-32000, -32000)`
//! and its size as `0x0`. The plugin already guards against persisting those
//! values, but a state file written by an older build (or a future
//! regression) can still contain them, and WebView2 then rejects the restored
//! bounds with `0x80070057` ("The parameter is incorrect"), leaving the app
//! unable to launch. See https://github.com/readest/readest/issues/4398.
//!
//! This module strips any window entry with invalid geometry from the state
//! file *before* the window-state plugin loads it, so the affected window
//! falls back to its default position and size instead of crashing.
//!
//! It also gives every book a window state of its own (`window_state_label`),
//! and starts a book that has none the way the last reader window was left
//! (`LastReader`).

use std::{collections::HashSet, path::Path, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, PhysicalPosition, PhysicalSize, RunEvent, Runtime, Window, WindowEvent,
};

/// Default filename used by `tauri-plugin-window-state`.
const STATE_FILENAME: &str = ".window-state.json";

/// Windows parks a minimized window at exactly `(-32000, -32000)`. Real
/// monitors sit only a few thousand pixels off the origin even in multi-display
/// setups (a 4K display left of the primary is `-3840`), so a saved coordinate
/// at or below `-16000` — roughly halfway to the sentinel and well past any
/// normal desktop — is the minimize marker rather than a real position. A
/// normal negative like `-1920` stays well above the cutoff and is kept.
const MIN_VALID_COORD: i64 = -16000;

/// Returns a sanitized copy of the window-state JSON when one or more window
/// entries have invalid geometry, or `None` when nothing needs to change
/// (already valid, empty, or unparseable).
fn sanitize_json(content: &str) -> Option<String> {
    let mut windows: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(content).ok()?;
    let before = windows.len();
    windows.retain(|_, state| has_valid_geometry(state));
    if windows.len() == before {
        return None;
    }
    serde_json::to_string_pretty(&windows).ok()
}

/// A window entry is only usable if it has a positive size and an on-screen
/// position. Missing fields are treated as valid so a schema change never
/// drops an otherwise-good entry.
fn has_valid_geometry(state: &serde_json::Value) -> bool {
    let int = |key: &str, default: i64| {
        state
            .get(key)
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(default)
    };
    int("width", 1) > 0
        && int("height", 1) > 0
        && int("x", 0) > MIN_VALID_COORD
        && int("y", 0) > MIN_VALID_COORD
}

/// Reads, sanitizes, and rewrites the window-state file at `path`. Removes the
/// file entirely when sanitizing leaves no valid entries.
fn sanitize_file(path: &Path) {
    let Ok(content) = std::fs::read_to_string(path) else {
        return;
    };
    let Some(sanitized) = sanitize_json(&content) else {
        return;
    };
    log::warn!("Removing invalid window geometry from {}", path.display());
    if sanitized.trim() == "{}" {
        let _ = std::fs::remove_file(path);
    } else {
        let _ = std::fs::write(path, sanitized);
    }
}

/// The part of a reader window's label that names its books, `reader-<books>`.
/// The label adds a number, as two windows can show the same book (see
/// `createReaderWindow` in `src/utils/nav.ts`). `None` for every other window,
/// `reader-<number>` included: that one was opened for files, not for a book.
fn reader_books(label: &str) -> Option<&str> {
    let (books, _number) = label.rsplit_once('-')?;
    books.starts_with("reader-").then_some(books)
}

/// The key a window's state is saved under: its label, except that the windows
/// of one book share one (#9594), and so do the in-app browser's.
pub(crate) fn window_state_label(label: &str) -> &str {
    reader_books(label).unwrap_or_else(|| crate::web_browser::window_state_label(label))
}

/// Where the last used reader window was, in the field names of the
/// window-state plugin.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Geometry {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
    fullscreen: bool,
}

/// `now`, but with the size and position to go back to from `last` while the
/// window fills the screen.
fn remembered(last: Option<Geometry>, now: Geometry) -> Geometry {
    match last {
        Some(last) if now.maximized || now.fullscreen => Geometry {
            maximized: now.maximized,
            fullscreen: now.fullscreen,
            ..last
        },
        _ => now,
    }
}

/// What a book opens with that was never opened in a window of its own.
#[derive(Default)]
struct LastReader {
    geometry: Mutex<Option<Geometry>>,
    /// State keys the window-state plugin has an entry for.
    saved: Mutex<HashSet<String>>,
}

/// File the last used reader window is kept in, next to `STATE_FILENAME`.
const LAST_READER_FILENAME: &str = ".last-reader-window.json";

impl LastReader {
    fn load(dir: &Path) -> Self {
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        let states: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&read(STATE_FILENAME)).unwrap_or_default();
        let geometry = serde_json::from_str(&read(LAST_READER_FILENAME))
            .ok()
            // Up to v0.12.26 the first reader window kept one state for all books.
            .or_else(|| serde_json::from_value(states.get("reader-0")?.clone()).ok());
        Self {
            geometry: Mutex::new(geometry),
            saved: Mutex::new(states.into_iter().map(|(label, _)| label).collect()),
        }
    }

    fn save(&self, dir: &Path) {
        if let Some(geometry) = *self.geometry.lock().unwrap() {
            if let Ok(json) = serde_json::to_string(&geometry) {
                let _ = std::fs::write(dir.join(LAST_READER_FILENAME), json);
            }
        }
    }

    fn remember<R: Runtime>(&self, window: &Window<R>) -> tauri::Result<()> {
        let size = window.inner_size()?;
        if window.is_minimized()? || size.width == 0 || size.height == 0 {
            return Ok(());
        }
        let position = window.outer_position()?;
        let now = Geometry {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: window.is_maximized()?,
            fullscreen: window.is_fullscreen()?,
        };
        let mut geometry = self.geometry.lock().unwrap();
        *geometry = Some(remembered(*geometry, now));
        Ok(())
    }
}

/// Gives `window` the size and place of the last used reader window.
fn place_like<R: Runtime>(window: &Window<R>, last: Geometry) -> tauri::Result<()> {
    // A step down and to the right of a window that is still open, so that it
    // isn't hidden.
    let others = window.app_handle().webview_windows();
    let beside_another = others
        .keys()
        .any(|label| label.starts_with("reader-") && label != window.label());
    let step = if beside_another {
        (30.0 * window.scale_factor()?) as i32
    } else {
        0
    };
    let (x, y) = (last.x + step, last.y + step);
    window.set_size(PhysicalSize::new(last.width, last.height))?;
    // The screen it was on may be gone.
    let on_a_screen = window.available_monitors()?.iter().any(|monitor| {
        let (origin, size) = (monitor.position(), monitor.size());
        (origin.x..origin.x + size.width as i32).contains(&x)
            && (origin.y..origin.y + size.height as i32).contains(&y)
    });
    if on_a_screen {
        window.set_position(PhysicalPosition::new(x, y))?;
    } else {
        window.center()?;
    }
    Ok(())
}

/// Lets `window` fill the screen if the last used reader window did.
fn fill_like<R: Runtime>(window: &Window<R>, last: Geometry) -> tauri::Result<()> {
    if last.maximized {
        window.maximize()?;
    }
    if last.fullscreen {
        window.set_fullscreen(true)?;
    }
    Ok(())
}

/// Tauri plugin that sanitizes the saved window state during setup, and places
/// a book without a saved state like the last reader window. Register it
/// immediately **before** `tauri-plugin-window-state`: the bad geometry is
/// gone before that plugin loads the file, and the size it records for a new
/// book is the one set here.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("window-state-sanitizer")
        .setup(|app, _api| {
            app.manage(match app.path().app_config_dir() {
                Ok(dir) => {
                    sanitize_file(&dir.join(STATE_FILENAME));
                    LastReader::load(&dir)
                }
                Err(_) => LastReader::default(),
            });
            Ok(())
        })
        .on_window_ready(|window| {
            let Some(books) = reader_books(window.label()) else {
                return;
            };
            let reader = window.state::<LastReader>();
            let is_new = !reader.saved.lock().unwrap().contains(books);
            // Out of the lock before the window moves: that waits for the main
            // thread, which takes the lock for the events of other windows.
            let last = *reader.geometry.lock().unwrap();
            if let (true, Some(last)) = (is_new, last) {
                if let Err(e) = place_like(&window, last) {
                    log::error!("Failed to place a book like the last reader window: {e}");
                }
            }
        })
        .build()
}

/// Tauri plugin that lets a new book fill the screen like the last reader
/// window, and keeps track of that window. Register it **after**
/// `tauri-plugin-window-state`, which would otherwise record the size of the
/// screen as the one to go back to.
pub fn last_reader<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("last-reader-window")
        .on_window_ready(|window| {
            let Some(books) = reader_books(window.label()) else {
                return;
            };
            let reader = window.state::<LastReader>();
            let is_new = reader.saved.lock().unwrap().insert(books.to_string());
            let last = *reader.geometry.lock().unwrap();
            if let (true, Some(last)) = (is_new, last) {
                if let Err(e) = fill_like(&window, last) {
                    log::error!("Failed to open a book like the last reader window: {e}");
                }
            }
            let reader_window = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::Focused(true) = event
                {
                    let _ = reader_window.state::<LastReader>().remember(&reader_window);
                }
            });
        })
        .on_event(|app, event| {
            if let RunEvent::Exit = event {
                if let Ok(dir) = app.path().app_config_dir() {
                    app.state::<LastReader>().save(&dir);
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::{
        remembered, sanitize_json, window_state_label, Geometry, LastReader, LAST_READER_FILENAME,
        STATE_FILENAME,
    };

    const VALID: &str = r#"{"main":{"width":1280,"height":800,"x":100,"y":100,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false}}"#;

    #[test]
    fn keeps_valid_state() {
        assert!(sanitize_json(VALID).is_none());
    }

    #[test]
    fn keeps_negative_multi_monitor_position() {
        // A monitor to the left yields a legitimately negative x (e.g. -1920).
        let json = r#"{"main":{"width":1280,"height":800,"x":-1920,"y":0}}"#;
        assert!(sanitize_json(json).is_none());
    }

    #[test]
    fn keeps_deep_multi_monitor_position() {
        // Even a few stacked displays left of the primary stay well above the
        // cutoff (three 4K monitors reach only ~ -11520).
        let json = r#"{"main":{"width":1280,"height":800,"x":-11520,"y":0}}"#;
        assert!(sanitize_json(json).is_none());
    }

    #[test]
    fn drops_minimized_sentinel_position() {
        let json = r#"{"main":{"width":800,"height":600,"x":-32000,"y":-32000}}"#;
        assert_eq!(sanitize_json(json).as_deref().map(str::trim), Some("{}"));
    }

    #[test]
    fn drops_zero_size() {
        let json = r#"{"main":{"width":0,"height":0,"x":100,"y":100}}"#;
        assert!(sanitize_json(json).is_some());
    }

    #[test]
    fn keeps_good_entry_drops_bad_entry() {
        let json = r#"{"good":{"width":1280,"height":800,"x":0,"y":0},"bad":{"width":0,"height":0,"x":-32000,"y":-32000}}"#;
        let out = sanitize_json(json).expect("file changed");
        assert!(out.contains("good"));
        assert!(!out.contains("bad"));
    }

    #[test]
    fn ignores_unparseable_content() {
        assert!(sanitize_json("not json").is_none());
    }

    #[test]
    fn saves_the_state_of_a_reader_window_by_its_books() {
        // Whichever number the window got.
        assert_eq!(window_state_label("reader-a1b2-0"), "reader-a1b2");
        assert_eq!(window_state_label("reader-a1b2-1"), "reader-a1b2");
        assert_eq!(window_state_label("reader-c3d4-0"), "reader-c3d4");
        assert_eq!(window_state_label("reader-a1b2_c3d4-0"), "reader-a1b2_c3d4");
        // Other windows are saved as before.
        assert_eq!(window_state_label("reader-0"), "reader-0");
        assert_eq!(window_state_label("main"), "main");
        assert_eq!(window_state_label("updater"), "updater");
        assert_eq!(window_state_label("browser-42"), "browser");
    }

    const LAST: Geometry = Geometry {
        x: 100,
        y: 50,
        width: 900,
        height: 700,
        maximized: false,
        fullscreen: false,
    };

    #[test]
    fn remembers_the_size_to_go_back_to_while_a_window_fills_the_screen() {
        let screen = Geometry {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            ..LAST
        };
        let maximized = Geometry {
            maximized: true,
            ..screen
        };
        let expected = Geometry {
            maximized: true,
            ..LAST
        };
        assert_eq!(remembered(Some(LAST), maximized), expected);
        let fullscreen = Geometry {
            fullscreen: true,
            ..screen
        };
        let expected = Geometry {
            fullscreen: true,
            ..LAST
        };
        assert_eq!(remembered(Some(LAST), fullscreen), expected);
        // Resized by hand to the same size, it is a size like any other.
        assert_eq!(remembered(Some(LAST), screen), screen);
        assert_eq!(remembered(None, maximized), maximized);
    }

    #[test]
    fn a_new_book_opens_like_the_last_reader_window() {
        let dir = std::env::temp_dir().join(format!("window-state-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let load = || LastReader::load(&dir);
        assert_eq!(*load().geometry.lock().unwrap(), None);

        // From a version that numbered the windows: like the first of them.
        let state = r#"{"main":{"width":1280,"height":800,"x":1,"y":2,"prev_x":0,"prev_y":0,"maximized":true,"visible":true,"decorated":true,"fullscreen":false},
            "reader-0":{"width":900,"height":700,"x":100,"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false}}"#;
        std::fs::write(dir.join(STATE_FILENAME), state).unwrap();
        assert_eq!(*load().geometry.lock().unwrap(), Some(LAST));
        assert!(load().saved.lock().unwrap().contains("reader-0"));

        // From then on, like the last one used.
        let wide = Geometry {
            width: 1400,
            ..LAST
        };
        let reader = LastReader::default();
        *reader.geometry.lock().unwrap() = Some(wide);
        reader.save(&dir);
        assert!(dir.join(LAST_READER_FILENAME).exists());
        assert_eq!(*load().geometry.lock().unwrap(), Some(wide));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
