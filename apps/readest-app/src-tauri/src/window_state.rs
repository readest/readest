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
//! and opens a book that has none like the last used reader window
//! (`last_reader`).

use std::{collections::HashMap, path::Path, sync::Mutex};

use serde::Deserialize;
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

/// Tauri plugin that sanitizes the saved window state during setup. Register it
/// immediately **before** `tauri-plugin-window-state` so the bad geometry is
/// gone before that plugin loads the file.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("window-state-sanitizer")
        .setup(|app, _api| {
            if let Ok(dir) = app.path().app_config_dir() {
                sanitize_file(&dir.join(STATE_FILENAME));
            }
            Ok(())
        })
        .build()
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

/// The part of the window-state plugin's entries that a new book takes over.
/// Its own cache is private, so the open windows are followed here as well.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
struct Geometry {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
    fullscreen: bool,
}

impl Geometry {
    /// Takes in a move or a resize. While the window fills the screen, the
    /// size and position to go back to stay.
    fn update(&mut self, event: &WindowEvent, maximized: bool, fullscreen: bool) {
        self.maximized = maximized;
        self.fullscreen = fullscreen;
        if maximized || fullscreen {
            return;
        }
        match event {
            WindowEvent::Moved(position) => (self.x, self.y) = (position.x, position.y),
            WindowEvent::Resized(size) => (self.width, self.height) = (size.width, size.height),
            _ => {}
        }
    }
}

/// The state every book's window was left in, and which one was used last.
struct ReaderWindows {
    books: HashMap<String, Geometry>,
    last: String,
}

/// File the key of the last used reader window is kept in, next to
/// `STATE_FILENAME`.
const LAST_READER_FILENAME: &str = ".last-reader-window";

impl ReaderWindows {
    fn load(dir: &Path) -> Self {
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        let states: HashMap<String, serde_json::Value> =
            serde_json::from_str(&read(STATE_FILENAME)).unwrap_or_default();
        let books = states
            .into_iter()
            .filter_map(|(key, mut state)| {
                // As the plugin does when it restores a maximized window.
                if state["maximized"] == true {
                    state["x"] = state["prev_x"].take();
                    state["y"] = state["prev_y"].take();
                }
                Some((key, serde_json::from_value(state).ok()?))
            })
            .collect();
        let last = match read(LAST_READER_FILENAME) {
            // Up to v0.12.26 the first reader window kept one state for all books.
            last if last.is_empty() => "reader-0".to_string(),
            last => last,
        };
        Self { books, last }
    }

    /// Where to open the window of `books`, which becomes the last used one.
    /// `None` when it has a state of its own or there is none to take over.
    fn open(&mut self, books: &str, step: i32) -> Option<Geometry> {
        let last = std::mem::replace(&mut self.last, books.to_string());
        if self.books.contains_key(books) {
            return None;
        }
        let mut geometry = *self.books.get(&last)?;
        geometry.x += step;
        geometry.y += step;
        self.books.insert(books.to_string(), geometry);
        Some(geometry)
    }
}

type ReaderWindowsState = Mutex<ReaderWindows>;

fn place<R: Runtime>(window: &Window<R>, geometry: Geometry) -> tauri::Result<()> {
    window.set_size(PhysicalSize::new(geometry.width, geometry.height))?;
    // The screen it was on may be gone.
    let on_a_screen = window.available_monitors()?.iter().any(|monitor| {
        let (origin, size) = (monitor.position(), monitor.size());
        (origin.x..origin.x + size.width as i32).contains(&geometry.x)
            && (origin.y..origin.y + size.height as i32).contains(&geometry.y)
    });
    if on_a_screen {
        window.set_position(PhysicalPosition::new(geometry.x, geometry.y))
    } else {
        window.center()
    }
}

fn fill_screen<R: Runtime>(window: &Window<R>, geometry: Geometry) -> tauri::Result<()> {
    if geometry.maximized {
        window.maximize()?;
    }
    if geometry.fullscreen {
        window.set_fullscreen(true)?;
    }
    Ok(())
}

fn on_reader_ready<R: Runtime>(window: Window<R>) -> tauri::Result<()> {
    let Some(books) = reader_books(window.label()).map(str::to_string) else {
        return Ok(());
    };
    // A step down and to the right of a window that is still open, so that it
    // isn't hidden.
    let beside_another = window
        .app_handle()
        .webview_windows()
        .keys()
        .any(|label| label.starts_with("reader-") && label != window.label());
    let step = if beside_another {
        (30.0 * window.scale_factor()?) as i32
    } else {
        0
    };
    let (position, size) = (window.outer_position()?, window.inner_size()?);
    let created = Geometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized: false,
        fullscreen: false,
    };
    // Never held while calling the window: that waits for the main thread,
    // which takes it for the events below.
    let geometry = {
        let state = window.state::<ReaderWindowsState>();
        let mut readers = state.lock().unwrap();
        let geometry = readers.open(&books, step);
        readers.books.entry(books.clone()).or_insert(created);
        geometry
    };

    // On macOS a new size arrives later. The window may fill the screen only
    // then, or the window-state plugin never sees the size to go back to.
    let resized = geometry.is_some_and(|g| (g.width, g.height) != (created.width, created.height));
    let to_fill = Mutex::new(geometry.filter(|_| resized));
    let reader = window.clone();
    window.on_window_event(move |event| {
        let state = reader.state::<ReaderWindowsState>();
        match event {
            WindowEvent::Focused(true) => state.lock().unwrap().last = books.clone(),
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                if reader.is_minimized().unwrap_or_default() {
                    return;
                }
                let maximized = reader.is_maximized().unwrap_or_default();
                let fullscreen = reader.is_fullscreen().unwrap_or_default();
                if let Some(geometry) = state.lock().unwrap().books.get_mut(&books) {
                    geometry.update(event, maximized, fullscreen);
                }
            }
            _ => {}
        }
        if let WindowEvent::Resized(size) = event {
            if (size.width, size.height) != (created.width, created.height) {
                // Out of the lock first: filling the screen can resize the
                // window, and so come back here, before it returns.
                let geometry = to_fill.lock().unwrap().take();
                if let Some(geometry) = geometry {
                    let _ = fill_screen(&reader, geometry);
                }
            }
        }
    });

    if let Some(geometry) = geometry {
        place(&window, geometry)?;
        if !resized {
            fill_screen(&window, geometry)?;
        }
    }
    Ok(())
}

/// Tauri plugin that opens a book without a saved window state like the last
/// used reader window. Register it **after** `tauri-plugin-window-state`, which
/// then sees the window take its size, and only after that fill the screen.
pub fn last_reader<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("last-reader-window")
        .setup(|app, _api| {
            let dir = app.path().app_config_dir().unwrap_or_default();
            app.manage(Mutex::new(ReaderWindows::load(&dir)));
            Ok(())
        })
        .on_window_ready(|window| {
            if let Err(e) = on_reader_ready(window) {
                log::error!("Failed to open a book like the last reader window: {e}");
            }
        })
        .on_event(|app, event| {
            if let RunEvent::Exit = event {
                if let Ok(dir) = app.path().app_config_dir() {
                    let state = app.state::<ReaderWindowsState>();
                    let last = state.lock().unwrap().last.clone();
                    let _ = std::fs::write(dir.join(LAST_READER_FILENAME), last);
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::{
        sanitize_json, window_state_label, Geometry, ReaderWindows, LAST_READER_FILENAME,
        STATE_FILENAME,
    };
    use std::collections::HashMap;
    use tauri::{PhysicalPosition, PhysicalSize, WindowEvent};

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

    const LEFT: Geometry = Geometry {
        x: 100,
        y: 50,
        width: 900,
        height: 700,
        maximized: false,
        fullscreen: false,
    };

    #[test]
    fn keeps_the_size_to_go_back_to_while_a_window_fills_the_screen() {
        let to_corner = WindowEvent::Moved(PhysicalPosition::new(0, 0));
        let to_screen = WindowEvent::Resized(PhysicalSize::new(1920, 1080));
        for (maximized, fullscreen) in [(true, false), (false, true)] {
            let mut geometry = LEFT;
            geometry.update(&to_corner, maximized, fullscreen);
            geometry.update(&to_screen, maximized, fullscreen);
            let expected = Geometry {
                maximized,
                fullscreen,
                ..LEFT
            };
            assert_eq!(geometry, expected);
        }
        // Resized by hand to the same size, it is a size like any other.
        let mut geometry = LEFT;
        geometry.update(&to_corner, false, false);
        geometry.update(&to_screen, false, false);
        let expected = Geometry {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            ..LEFT
        };
        assert_eq!(geometry, expected);
    }

    #[test]
    fn a_new_book_opens_like_the_last_used_one() {
        let mut readers = ReaderWindows {
            books: HashMap::from([("reader-a".to_string(), LEFT)]),
            last: "reader-a".to_string(),
        };
        // A book that was open before has its own state.
        assert_eq!(readers.open("reader-a", 0), None);
        assert_eq!(readers.open("reader-b", 0), Some(LEFT));
        // Opened right after it, before either window has moved: a step on.
        let beside = Geometry {
            x: 130,
            y: 80,
            ..LEFT
        };
        assert_eq!(readers.open("reader-c", 30), Some(beside));
        assert_eq!(readers.last, "reader-c");
        assert_eq!(readers.open("reader-b", 30), None);
    }

    #[test]
    fn knows_the_last_used_book_after_a_restart() {
        let dir = std::env::temp_dir().join(format!("last-reader-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // The first start ever: nothing to take over.
        assert_eq!(ReaderWindows::load(&dir).open("reader-a", 0), None);

        let entry = |x: i32| {
            format!(
                r#"{{"width":900,"height":700,"x":{x},"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false}}"#
            )
        };
        let states = format!(
            r#"{{"main":{},"reader-0":{},"reader-a":{}}}"#,
            entry(1),
            entry(100),
            entry(300)
        );
        std::fs::write(dir.join(STATE_FILENAME), states).unwrap();
        // From a version that numbered the windows: like the first of them.
        assert_eq!(ReaderWindows::load(&dir).open("reader-b", 0), Some(LEFT));
        std::fs::write(dir.join(LAST_READER_FILENAME), "reader-a").unwrap();
        let expected = Geometry { x: 300, ..LEFT };
        assert_eq!(
            ReaderWindows::load(&dir).open("reader-b", 0),
            Some(expected)
        );

        // Left maximized: its entry has the corner of the screen as its
        // position, and the one to go back to beside it.
        let maximized = r#"{"reader-a":{"width":900,"height":700,"x":0,"y":0,"prev_x":100,"prev_y":50,"maximized":true,"visible":true,"decorated":true,"fullscreen":false}}"#;
        std::fs::write(dir.join(STATE_FILENAME), maximized).unwrap();
        let expected = Geometry {
            maximized: true,
            ..LEFT
        };
        assert_eq!(
            ReaderWindows::load(&dir).open("reader-b", 0),
            Some(expected)
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
