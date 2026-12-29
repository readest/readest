//! CEF view snapshot for the mesh page-curl (#555), through the browser's
//! DevTools protocol (see `cdp.rs`). The observer pattern follows
//! `tauri-runtime-cef`'s own `Runtime.evaluate` callback.
//! `cover_webview_region` freezes a region behind an X11 window, which the
//! snapshot does not see. The runtime is always on X11, under Wayland too.

use std::any::Any;
use std::os::raw::{c_int, c_uint};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::Runtime;
use tauri_runtime_cef::cef::*;
use x11_dl::xlib;

use super::cdp;
use crate::models::CaptureWebviewRegionRequest;

/// Chromium produces a fresh frame for the screenshot, so the first one can
/// take longer than WebKit's snapshot on macOS. A timeout makes the JS side
/// give up on captured turns for the session, so leave room.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(1000);

/// DevTools message ids, kept far above the small ids the runtime hands its
/// own messages so an observer never claims another caller's result.
static NEXT_MESSAGE_ID: AtomicI32 = AtomicI32::new(0x4000_0000);

type SnapshotSender = mpsc::Sender<Result<Vec<u8>, String>>;
/// The observer's registration. It keeps the observer alive and the
/// observer holds it, so every way out of a capture must take it: the
/// result, the DevTools agent detaching, or the caller timing out.
type SharedRegistration = Arc<Mutex<Option<Registration>>>;

pub fn capture_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> crate::Result<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    let registration = SharedRegistration::default();
    let observer_registration = registration.clone();
    window
        .with_webview(move |webview| {
            // Runs on the CEF UI thread, which also delivers the result.
            let webview: &dyn Any = &*webview;
            let Some(host) = webview
                .downcast_ref::<tauri_runtime_cef::Webview>()
                .and_then(|webview| webview.browser().host())
            else {
                let _ = tx.send(Err("not a CEF webview".into()));
                return;
            };
            request_screenshot(&host, tx, observer_registration);
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    match rx.recv_timeout(SNAPSHOT_TIMEOUT) {
        Ok(Ok(image)) => Ok(image),
        Ok(Err(err)) => Err(crate::Error::NativeBridgeError(err)),
        Err(_) => {
            // Unregister on the UI thread, where the observer lives.
            let _ = window.with_webview(move |_| drop(registration.lock().unwrap().take()));
            Err(crate::Error::NativeBridgeError(
                "webview snapshot timed out".into(),
            ))
        }
    }
}

fn request_screenshot(host: &BrowserHost, tx: SnapshotSender, registration: SharedRegistration) {
    let message_id = NEXT_MESSAGE_ID.fetch_add(1, Ordering::Relaxed);
    let tx = Arc::new(Mutex::new(Some(tx)));
    let mut observer =
        ScreenshotDevToolsObserver::new(message_id, tx.clone(), registration.clone());
    let Some(observer_registration) = host.add_dev_tools_message_observer(Some(&mut observer))
    else {
        send(&tx, Err("cannot observe DevTools messages".into()));
        return;
    };
    *registration.lock().unwrap() = Some(observer_registration);

    let message = format!(
        r#"{{"id":{message_id},"method":"{}","params":{}}}"#,
        cdp::SCREENSHOT_METHOD,
        cdp::screenshot_params(),
    );
    if host.send_dev_tools_message(Some(message.as_bytes())) != 1 {
        let _ = registration.lock().unwrap().take();
        send(&tx, Err("DevTools message not sent".into()));
    }
}

fn send(tx: &Mutex<Option<SnapshotSender>>, result: Result<Vec<u8>, String>) {
    if let Some(tx) = tx.lock().unwrap().take() {
        let _ = tx.send(result);
    }
}

wrap_dev_tools_message_observer! {
    struct ScreenshotDevToolsObserver {
        message_id: c_int,
        tx: Arc<Mutex<Option<SnapshotSender>>>,
        registration: SharedRegistration,
    }

    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(
            &self,
            _browser: Option<&mut Browser>,
            message_id: c_int,
            success: c_int,
            result: Option<&[u8]>,
        ) {
            if message_id != self.message_id {
                return;
            }
            let result = result.unwrap_or_default();
            send(
                &self.tx,
                if success != 0 {
                    cdp::decode_screenshot(result)
                } else {
                    Err(String::from_utf8_lossy(result).into_owned())
                },
            );
            // Unregisters this observer.
            let _ = self.registration.lock().unwrap().take();
        }

        // CEF drops pending results when the agent detaches.
        fn on_dev_tools_agent_detached(&self, _browser: Option<&mut Browser>) {
            send(&self.tx, Err("DevTools agent detached".into()));
            let _ = self.registration.lock().unwrap().take();
        }
    }
}

/// Freeze a webview region, in device pixels, behind a window that shows what
/// the browser's window shows there. The token is the X11 id of the cover.
pub fn cover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    payload: CaptureWebviewRegionRequest,
) -> crate::Result<u32> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |webview| {
            let webview: &dyn Any = &*webview;
            let browser = webview
                .downcast_ref::<tauri_runtime_cef::Webview>()
                .and_then(|webview| webview.browser().host())
                .map_or(0, |host| host.window_handle());
            let _ = tx.send(with_display(|xlib, display| unsafe {
                show_cover(xlib, display, browser as xlib::Window, payload)
            }));
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    rx.recv()
        .ok()
        .flatten()
        .ok_or_else(|| crate::Error::NativeBridgeError("cannot cover the webview".into()))
}

/// Remove the cover put up by `cover_webview_region`. Closing the browser's
/// window removes the cover too, and then this callback never runs.
pub fn uncover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    token: u32,
) -> crate::Result<()> {
    window
        .with_webview(move |_| {
            with_display(|xlib, display| unsafe {
                (xlib.XDestroyWindow)(display, token.into());
                (xlib.XFlush)(display);
                Some(())
            });
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))
}

/// Run `f` on CEF's own X connection. Must run on the CEF UI thread.
fn with_display<T>(f: impl FnOnce(&xlib::Xlib, *mut xlib::Display) -> Option<T>) -> Option<T> {
    let xlib = xlib::Xlib::open().ok()?;
    let display = get_xdisplay() as *mut xlib::Display;
    (!display.is_null()).then(|| f(&xlib, display)).flatten()
}

/// The X server copies the pixels into the cover's background, so the window
/// appears already drawn. A window that selects no events lets the pointer's
/// reach the browser's window, its parent.
///
/// SAFETY: `display` must be CEF's open connection, on the CEF UI thread.
unsafe fn show_cover(
    xlib: &xlib::Xlib,
    display: *mut xlib::Display,
    browser: xlib::Window,
    region: CaptureWebviewRegionRequest,
) -> Option<u32> {
    let mut attributes: xlib::XWindowAttributes = std::mem::zeroed();
    if browser == 0 || (xlib.XGetWindowAttributes)(display, browser, &mut attributes) == 0 {
        return None;
    }
    let (x, y) = (region.x as c_int, region.y as c_int);
    let (width, height) = (region.width as c_uint, region.height as c_uint);

    let pixels = (xlib.XCreatePixmap)(display, browser, width, height, attributes.depth as c_uint);
    let mut values: xlib::XGCValues = std::mem::zeroed();
    // Chromium's GPU process draws into a child of the browser's window.
    values.subwindow_mode = xlib::IncludeInferiors;
    let mask = xlib::GCSubwindowMode | xlib::GCGraphicsExposures;
    let gc = (xlib.XCreateGC)(display, browser, mask.into(), &mut values);
    (xlib.XCopyArea)(display, browser, pixels, gc, x, y, width, height, 0, 0);
    (xlib.XFreeGC)(display, gc);

    let mut background: xlib::XSetWindowAttributes = std::mem::zeroed();
    background.background_pixmap = pixels;
    let cover = (xlib.XCreateWindow)(
        display,
        browser,
        x,
        y,
        width,
        height,
        0,
        xlib::CopyFromParent,
        xlib::InputOutput as c_uint,
        std::ptr::null_mut(),
        xlib::CWBackPixmap,
        &mut background,
    );
    (xlib.XFreePixmap)(display, pixels);
    (xlib.XMapRaised)(display, cover);
    (xlib.XSync)(display, xlib::False);
    Some(cover as u32)
}
