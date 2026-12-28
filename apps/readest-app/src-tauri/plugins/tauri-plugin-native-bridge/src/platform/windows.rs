//! WebView2 view snapshot for the mesh page-curl (#555), through the
//! DevTools protocol (see `cdp.rs`). `ICoreWebView2::CapturePreview` would
//! also capture the whole view, but only as slow-to-encode PNG.
//! `cover_webview_region` freezes a region behind a window of its own, which
//! the snapshot does not see.

use std::sync::mpsc;
use std::time::Duration;

use tauri::Runtime;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
use windows::Win32::Foundation::{HWND, POINT, SIZE};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{
    BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    GetDC, ReleaseDC, SelectObject, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, ShowWindow, UpdateLayeredWindow, SW_SHOWNA, ULW_OPAQUE,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
};
use windows_core::{w, HSTRING, PCWSTR};

use super::cdp;
use crate::models::CaptureWebviewRegionRequest;

/// Chromium produces a fresh frame for the screenshot, so the first one can
/// take longer than WebKit's snapshot on macOS. A timeout makes the JS side
/// give up on captured turns for the session, so leave room.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(1000);

pub fn capture_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> crate::Result<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    window
        .with_webview(move |webview| {
            // Runs on the UI thread, where WebView2 must be called and where
            // its completion handler is later delivered.
            let error_tx = tx.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, json| {
                    let _ = tx.send(
                        result
                            .map_err(|e| e.to_string())
                            .and_then(|()| cdp::decode_screenshot(json.as_bytes())),
                    );
                    Ok(())
                },
            ));
            let called = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &HSTRING::from(cdp::SCREENSHOT_METHOD),
                        &HSTRING::from(cdp::screenshot_params()),
                        &handler,
                    )
                })
            };
            if let Err(e) = called {
                let _ = error_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    match rx.recv_timeout(SNAPSHOT_TIMEOUT) {
        Ok(Ok(image)) => Ok(image),
        Ok(Err(err)) => Err(crate::Error::NativeBridgeError(err)),
        Err(_) => Err(crate::Error::NativeBridgeError(
            "webview snapshot timed out".into(),
        )),
    }
}

/// Freeze a webview region, in device pixels, behind a window that shows what
/// is on the screen there. The token is the window's handle, which Windows
/// keeps within 32 bits.
pub fn cover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    payload: CaptureWebviewRegionRequest,
) -> crate::Result<u32> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // The UI thread owns the cover, so it can also destroy it.
            let _ = tx.send(unsafe { show_cover(&webview.controller(), payload) });
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    let token = rx
        .recv()
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    // Wait until the cover is on the screen, or the page could change first.
    let _ = unsafe { DwmFlush() };
    Ok(token)
}

/// Remove the cover put up by `cover_webview_region`.
pub fn uncover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    token: u32,
) -> crate::Result<()> {
    window
        .run_on_main_thread(move || {
            let _ = unsafe { DestroyWindow(HWND(token as usize as *mut _)) };
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))
}

/// SAFETY: must run on the UI thread, with a live WebView2 controller.
unsafe fn show_cover(
    controller: &ICoreWebView2Controller,
    region: CaptureWebviewRegionRequest,
) -> windows_core::Result<u32> {
    let mut owner = HWND::default();
    controller.ParentWindow(&mut owner)?;
    let mut position = POINT {
        x: region.x as i32,
        y: region.y as i32,
    };
    ClientToScreen(owner, &mut position).ok()?;
    let size = SIZE {
        cx: region.width as i32,
        cy: region.height as i32,
    };
    // Layered and transparent, so the pointer still reaches the page, and
    // WebView2 doesn't take the page for hidden and stop drawing it.
    let cover = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
        w!("STATIC"),
        PCWSTR::null(),
        WS_POPUP,
        position.x,
        position.y,
        size.cx,
        size.cy,
        Some(owner),
        None,
        None,
        None,
    )?;

    let screen = GetDC(None);
    let pixels = CreateCompatibleDC(Some(screen));
    let bitmap = CreateCompatibleBitmap(screen, size.cx, size.cy);
    let previous = SelectObject(pixels, bitmap.into());
    let drawn = BitBlt(
        pixels,
        0,
        0,
        size.cx,
        size.cy,
        Some(screen),
        position.x,
        position.y,
        SRCCOPY,
    )
    .and_then(|()| {
        UpdateLayeredWindow(
            cover,
            None,
            None,
            Some(&size),
            Some(pixels),
            Some(&POINT::default()),
            Default::default(),
            None,
            ULW_OPAQUE,
        )
    });
    SelectObject(pixels, previous);
    let _ = DeleteObject(bitmap.into());
    let _ = DeleteDC(pixels);
    ReleaseDC(None, screen);

    if let Err(error) = drawn {
        let _ = DestroyWindow(cover);
        return Err(error);
    }
    let _ = ShowWindow(cover, SW_SHOWNA);
    Ok(cover.0 as usize as u32)
}
