//! `BLITZ_TAURI_WINDOW=1|gray` (cargo feature `window`): shows each painted frame in an X11 window
//! (XWayland works) so a person can use the page. Mouse clicks become pointer events at the same
//! device pixels, and moves with the button held (a finger dragging on the Kindle) pointer moves;
//! the wheel clicks the right or left third (the reader's page-turn zones), and the arrow keys,
//! Space and Page Up/Down (a Kindle's page buttons) are key presses. `gray` shows frames as an
//! e-ink screen would; an 8-bit gray screen (Kindle's X server) always gets gray. The window keeps
//! the last frame for exposes and never paints on its own: what you see is what the runtime
//! painted.
use std::sync::{Arc, Mutex};

use x11rb::connection::{Connection, RequestConnection as _};
use x11rb::properties::WmSizeHints;
use x11rb::protocol::Event;
use x11rb::protocol::xproto::{
    AtomEnum, ClientMessageEvent, ConnectionExt as _, CreateGCAux, CreateWindowAux, EventMask,
    Gcontext, ImageFormat, PropMode, Window, WindowClass,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

/// Input for the page, in device pixels.
#[cfg_attr(test, derive(Debug, PartialEq))]
pub(crate) enum Input {
    Pointer {
        x: f32,
        y: f32,
        down: bool,
    },
    /// The pointer moved with the button held.
    Move {
        x: f32,
        y: f32,
    },
    /// A key pressed, by its name in the DOM.
    Key(&'static str),
    Close,
}

pub(crate) struct Display {
    conn: Arc<RustConnection>,
    target: Target,
    h: u16,
    /// The last frame as sent (rows of the window's pixels), redrawn on Expose.
    last: Arc<Mutex<Vec<u8>>>,
    /// The cairo frame `last` was made from (BGRX rows), to find what the next one changes.
    prev: Mutex<Vec<u8>>,
}

impl Display {
    /// `None` when the variable is unset or no X server answers. `BLITZ_TAURI_WM_NAME` replaces
    /// the window title: Kindle's window manager places a window by its title
    /// (`L:A_N:application_ID:<id>_PC:N_O:U` is a full-screen application with no Kindle bars).
    pub fn from_env(
        w: u32,
        h: u32,
        title: &str,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Option<Self> {
        let mode = std::env::var("BLITZ_TAURI_WINDOW")
            .ok()
            .filter(|v| !v.is_empty() && v != "0")?;
        let title = std::env::var("BLITZ_TAURI_WM_NAME").unwrap_or_else(|_| title.into());
        match Self::open(w as u16, h as u16, &title, mode == "gray", on_input) {
            Ok(d) => Some(d),
            Err(e) => {
                log::error!("BLITZ_TAURI_WINDOW: no X11 window: {e}");
                None
            }
        }
    }

    fn open(
        w: u16,
        h: u16,
        title: &str,
        gray: bool,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let (conn, screen_num) = RustConnection::connect(None)?;
        let conn = Arc::new(conn);
        let screen = &conn.setup().roots[screen_num];
        let (root, visual, depth, white) = (
            screen.root,
            screen.root_visual,
            screen.root_depth,
            screen.white_pixel,
        );
        let format = if depth == 8 {
            PixelFormat::Gray8 {
                invert: white < screen.black_pixel,
            }
        } else {
            PixelFormat::Bgrx { gray }
        };
        let win = conn.generate_id()?;
        let events = EventMask::EXPOSURE
            | EventMask::BUTTON_PRESS
            | EventMask::BUTTON_RELEASE
            | EventMask::BUTTON1_MOTION
            | EventMask::KEY_PRESS;
        conn.create_window(
            depth,
            win,
            root,
            0,
            0,
            w,
            h,
            0,
            WindowClass::INPUT_OUTPUT,
            visual,
            &CreateWindowAux::new()
                .background_pixel(white)
                .event_mask(events),
        )?;
        conn.change_property8(
            PropMode::REPLACE,
            win,
            AtomEnum::WM_NAME,
            AtomEnum::STRING,
            title.as_bytes(),
        )?;
        let size = Some((i32::from(w), i32::from(h)));
        WmSizeHints {
            min_size: size,
            max_size: size,
            ..WmSizeHints::default()
        }
        .set_normal_hints(&*conn, win)?;
        let protocols = conn.intern_atom(false, b"WM_PROTOCOLS")?.reply()?.atom;
        let delete = conn.intern_atom(false, b"WM_DELETE_WINDOW")?.reply()?.atom;
        conn.change_property32(PropMode::REPLACE, win, protocols, AtomEnum::ATOM, &[delete])?;
        let gc = conn.generate_id()?;
        conn.create_gc(gc, win, &CreateGCAux::new())?;
        conn.map_window(win)?;
        conn.flush()?;
        let target = Target {
            win,
            gc,
            depth,
            w,
            format,
        };
        let d = Self {
            conn: conn.clone(),
            target,
            h,
            last: Arc::default(),
            prev: Mutex::default(),
        };
        let (last, (cw, ch)) = (d.last.clone(), (f32::from(w), f32::from(h)));
        std::thread::spawn(move || {
            let click = |x: f32| {
                on_input(Input::Pointer {
                    x,
                    y: ch / 2.0,
                    down: true,
                });
                on_input(Input::Pointer {
                    x,
                    y: ch / 2.0,
                    down: false,
                });
            };
            let mut finger_down = false;
            while let Ok(ev) = conn.wait_for_event() {
                if let Some(input) = pointer_input(&ev) {
                    if let Input::Pointer { down, .. } = input {
                        finger_down = down;
                    }
                    on_input(input);
                    continue;
                }
                if let Some(key) = key_name(&ev) {
                    on_input(Input::Key(key));
                    continue;
                }
                if let Some(forward) = page_turn(&ev, finger_down) {
                    click(if forward { cw * 5.0 / 6.0 } else { cw / 6.0 });
                    continue;
                }
                match ev {
                    Event::Expose(e) if e.count == 0 => {
                        let rows = last.lock().unwrap();
                        if !rows.is_empty() {
                            let all = (0, 0, usize::from(w), usize::from(h));
                            let _ = put(&conn, target, &rows, all);
                        }
                    }
                    Event::ClientMessage(ClientMessageEvent { data, .. })
                        if data.as_data32()[0] == delete =>
                    {
                        on_input(Input::Close);
                        break;
                    }
                    _ => {}
                }
            }
        });
        Ok(d)
    }

    /// Shows a cairo RGB24 frame (`stride` bytes per row; BGRX on little-endian) that differs
    /// from the last only `within` a box, sending only the box that changed (each update is a
    /// refresh on e-ink). Returns that box, `None` when nothing changed.
    pub fn present(&self, data: &[u8], stride: usize, within: Rect) -> Option<Rect> {
        let Target { w, format, .. } = self.target;
        let size = (usize::from(w), usize::from(self.h));
        let mut shown = self.last.lock().unwrap();
        let mut prev = self.prev.lock().unwrap();
        let rect = update(&mut prev, &mut shown, data, stride, size, within, format);
        if let Some(rect) = rect
            && let Err(e) = put(&self.conn, self.target, &shown, rect)
        {
            log::error!("BLITZ_TAURI_WINDOW: {e}");
        }
        rect
    }
}

/// The window frames go to.
#[derive(Clone, Copy)]
struct Target {
    win: Window,
    gc: Gcontext,
    depth: u8,
    w: u16,
    format: PixelFormat,
}

/// How the window's pixels are laid out.
#[derive(Clone, Copy)]
enum PixelFormat {
    /// 32 bits per pixel, BGRX; `gray` shows the frame as an e-ink screen would.
    Bgrx { gray: bool },
    /// 8 bits per pixel on a StaticGray visual (Kindle's X server); `invert` when white is 0.
    Gray8 { invert: bool },
}

impl PixelFormat {
    fn bytes(self) -> usize {
        match self {
            PixelFormat::Gray8 { .. } => 1,
            PixelFormat::Bgrx { .. } => 4,
        }
    }
}

/// Cairo RGB24 pixels (BGRX on little-endian) as the window's pixels.
fn convert(src: &[u8], dst: &mut [u8], format: PixelFormat) {
    let luma = |p: &[u8; 4]| {
        ((u32::from(p[2]) * 77 + u32::from(p[1]) * 150 + u32::from(p[0]) * 29) >> 8) as u8
    };
    let src = src.as_chunks::<4>().0;
    match format {
        PixelFormat::Bgrx { gray: true } => {
            for (p, d) in src.iter().zip(dst.as_chunks_mut::<4>().0) {
                let g = luma(p);
                *d = [g, g, g, 0];
            }
        }
        PixelFormat::Gray8 { invert } => {
            for (p, d) in src.iter().zip(dst) {
                *d = if invert { !luma(p) } else { luma(p) };
            }
        }
        PixelFormat::Bgrx { gray: false } => dst.copy_from_slice(src.as_flattened()),
    }
}

/// Brings `shown` (the window's pixels) and `prev` (the cairo frame they came from) up to the
/// cairo frame `data` (`stride` bytes a row), which differs from `prev` only `within` a box;
/// returns the box of the window to send again, `None` when nothing changed. Each row is
/// compared, and what changed in it converted, in one pass: a Kindle's memory, not its CPU, sets
/// the pace.
fn update(
    prev: &mut Vec<u8>,
    shown: &mut Vec<u8>,
    data: &[u8],
    stride: usize,
    (w, h): (usize, usize),
    within: Rect,
    format: PixelFormat,
) -> Option<Rect> {
    // 8-bit rows: spans start and end on 4-byte boundaries, so the box's rows need no padding
    let (bytes, a) = (format.bytes(), 4 / format.bytes());
    let first = prev.len() != w * 4 * h;
    if first {
        prev.resize(w * 4 * h, 0);
        shown.resize(w * bytes * h, 0);
    }
    let (wx0, wy0, wx1, wy1) = if first { (0, 0, w, h) } else { within };
    let (mut x0, mut y0, mut x1, mut y1) = (w, None, 0, 0);
    for y in wy0..wy1 {
        let src = &data[y * stride..y * stride + w * 4];
        let old = &mut prev[y * w * 4..(y + 1) * w * 4];
        let (l, r) = if first {
            (0, w)
        } else {
            let (p, q) = (
                old[wx0 * 4..wx1 * 4].as_chunks::<4>().0,
                src[wx0 * 4..wx1 * 4].as_chunks::<4>().0,
            );
            let Some(l) = p.iter().zip(q).position(|(p, q)| p != q) else {
                continue;
            };
            let r = p.iter().zip(q).rposition(|(p, q)| p != q).unwrap() + 1;
            (wx0 + l, wx0 + r)
        };
        let (l, r) = (l / a * a, (r.div_ceil(a) * a).min(w));
        let span = &src[l * 4..r * 4];
        convert(
            span,
            &mut shown[(y * w + l) * bytes..(y * w + r) * bytes],
            format,
        );
        old[l * 4..r * 4].copy_from_slice(span);
        y0.get_or_insert(y);
        y1 = y + 1;
        x0 = x0.min(l);
        x1 = x1.max(r);
    }
    y0.map(|y0| (x0, y0, x1, y1))
}

/// The pointer input an X event carries: the first button pressed or released, or the pointer
/// moved with it held (the window asks for no other motion). On the Kindle a finger is that
/// button: without its moves, a drag reached the page as a tap where it ended.
fn pointer_input(ev: &Event) -> Option<Input> {
    match ev {
        Event::ButtonPress(e) | Event::ButtonRelease(e) if e.detail == 1 => Some(Input::Pointer {
            x: f32::from(e.event_x),
            y: f32::from(e.event_y),
            down: e.response_type & 0x7f == x11rb::protocol::xproto::BUTTON_PRESS_EVENT,
        }),
        Event::MotionNotify(e) => Some(Input::Move {
            x: f32::from(e.event_x),
            y: f32::from(e.event_y),
        }),
        _ => None,
    }
}

/// The key an X key press is, by its name in the DOM (evdev keycodes). A Kindle's page buttons
/// are Page Up and Page Down: its window manager passes them on, swapped where the model or the
/// reader's setting asks for it, to a window with `WT:true` in its title.
fn key_name(ev: &Event) -> Option<&'static str> {
    let Event::KeyPress(e) = ev else { return None };
    Some(match e.detail {
        65 => " ",
        111 => "ArrowUp",
        112 => "PageUp",
        113 => "ArrowLeft",
        114 => "ArrowRight",
        116 => "ArrowDown",
        117 => "PageDown",
        _ => return None,
    })
}

/// Whether a wheel turn turns the page forward (`true`, a click on the right third) or back (a
/// click on the left third): 4 up = back, 5 down = forward (press only). Never while a finger is
/// down: the Kindle's touch driver adds wheel presses to a quick swipe, whose moves the page
/// already gets, and a click there would end the swipe.
fn page_turn(ev: &Event, finger_down: bool) -> Option<bool> {
    if finger_down {
        return None;
    }
    match ev {
        Event::ButtonPress(e) if e.detail == 4 => Some(false),
        Event::ButtonPress(e) if e.detail == 5 => Some(true),
        _ => None,
    }
}

/// A box of pixels: left, top, right, bottom (right and bottom exclusive).
pub(crate) type Rect = (usize, usize, usize, usize);

/// PutImage in row bands that fit the server's request size.
fn put(
    conn: &RustConnection,
    Target {
        win,
        gc,
        depth,
        w,
        format,
    }: Target,
    rows: &[u8],
    (x0, y0, x1, y1): Rect,
) -> Result<(), Box<dyn std::error::Error>> {
    let bytes = format.bytes();
    let row = usize::from(w) * bytes;
    let part = (x1 - x0) * bytes;
    let band = ((conn.maximum_request_bytes() - 64) / part).max(1);
    for top in (y0..y1).step_by(band) {
        let bottom = (top + band).min(y1);
        // row by row: a byte-by-byte collect cost a Kindle ~1 ms per 30 KB sent
        let mut data = Vec::with_capacity((bottom - top) * part);
        for y in top..bottom {
            data.extend_from_slice(&rows[y * row + x0 * bytes..y * row + x1 * bytes]);
        }
        conn.put_image(
            ImageFormat::Z_PIXMAP,
            win,
            gc,
            (x1 - x0) as u16,
            (bottom - top) as u16,
            x0 as i16,
            top as i16,
            0,
            depth,
            &data,
        )?;
    }
    conn.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Input, PixelFormat, convert, key_name, page_turn, pointer_input, update};
    use x11rb::protocol::Event;
    use x11rb::protocol::xproto::{
        BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ButtonPressEvent, KeyButMask, KeyPressEvent,
        MotionNotifyEvent,
    };

    // The Kindle's touch driver adds a wheel press to a quick swipe while the finger is down (the
    // trace logged a swipe from (464, 861) to (484, 1115) with a back-turn click at (179, 724)
    // between its press and release): the click reset the pan and clicked what lay under it.
    #[test]
    fn a_wheel_turns_the_page_only_with_no_finger_down() {
        let wheel = |detail| {
            Event::ButtonPress(ButtonPressEvent {
                response_type: BUTTON_PRESS_EVENT,
                detail,
                ..Default::default()
            })
        };
        let events = [wheel(4), wheel(5)];
        assert_eq!(
            events.each_ref().map(|e| page_turn(e, false)),
            [Some(false), Some(true)]
        );
        assert_eq!(events.each_ref().map(|e| page_turn(e, true)), [None; 2]);
    }

    // A Kindle's page buttons were clicks at the sides of the screen, which open a book in the
    // library and turn backwards with Swap Click Sides.
    #[test]
    fn a_page_button_is_a_key_press_not_a_click() {
        let key = |detail| {
            Event::KeyPress(KeyPressEvent {
                detail,
                ..Default::default()
            })
        };
        assert_eq!(
            [112, 117, 73].map(|code| key_name(&key(code))),
            [Some("PageUp"), Some("PageDown"), None]
        );
        assert_eq!(
            [112, 117].map(|code| page_turn(&key(code), false)),
            [None; 2]
        );
    }

    // A drag on the Kindle's touch screen: the finger lands, moves with the button held, lifts.
    #[test]
    fn a_drag_reaches_the_page_as_a_press_moves_and_a_release() {
        let button = |response_type, x, y| ButtonPressEvent {
            response_type,
            detail: 1,
            event_x: x,
            event_y: y,
            ..Default::default()
        };
        let events = [
            Event::ButtonPress(button(BUTTON_PRESS_EVENT, 800, 919)),
            Event::MotionNotify(MotionNotifyEvent {
                event_x: 798,
                event_y: 880,
                state: KeyButMask::BUTTON1,
                ..Default::default()
            }),
            Event::ButtonRelease(button(BUTTON_RELEASE_EVENT, 792, 700)),
        ];
        let inputs: Vec<_> = events.iter().map(pointer_input).collect();
        assert_eq!(
            inputs,
            [
                Some(Input::Pointer {
                    x: 800.0,
                    y: 919.0,
                    down: true
                }),
                Some(Input::Move { x: 798.0, y: 880.0 }),
                Some(Input::Pointer {
                    x: 792.0,
                    y: 700.0,
                    down: false
                }),
            ]
        );
    }

    // Converting every frame to the window's pixels took 34 ms a frame on a Kindle, and half of
    // a page turn's frames change nothing.
    #[test]
    fn a_frame_converts_only_the_box_that_changed() {
        let (w, h, stride) = (16, 8, 16 * 4 + 8);
        let white = vec![255u8; stride * h];
        let gray = PixelFormat::Gray8 { invert: false };
        let (mut prev, mut shown) = (Vec::new(), Vec::new());
        let mut show = |frame: &[u8], shown: &mut Vec<u8>| {
            update(&mut prev, shown, frame, stride, (w, h), (0, 0, w, h), gray)
        };
        assert_eq!(show(&white, &mut shown), Some((0, 0, w, h)));
        assert_eq!(shown, vec![255u8; w * h]);
        // a window pixel the frame doesn't explain stays: an unchanged frame converts nothing
        shown[0] = 7;
        assert_eq!(show(&white, &mut shown), None);
        assert_eq!(shown[0], 7);
        let mut new = white.clone();
        new[3 * stride + 5 * 4..][..3].fill(0); // (5, 3) black
        new[5 * stride + 9 * 4..][..3].fill(0); // (9, 5)
        new[6 * stride + w * 4] = 0; // stride padding is not a pixel
        // 8-bit rows: the box's edges on 4-byte boundaries, so they need no padding
        assert_eq!(show(&new, &mut shown), Some((4, 3, 12, 6)));
        assert_eq!(
            (shown[3 * w + 5], shown[5 * w + 9], shown[3 * w + 4]),
            (0, 0, 255)
        );
        assert_eq!(shown[0], 7);
    }

    // Each frame sent to the window is an update on e-ink; a page turn paints several frames
    // that change nothing or only the page number, and each went out whole.
    #[test]
    fn a_frame_sends_only_what_changed() {
        let (w, h) = (16, 8);
        let bgrx = PixelFormat::Bgrx { gray: false };
        let old = vec![255u8; w * 4 * h];
        let (mut prev, mut shown) = (Vec::new(), Vec::new());
        let mut show = |frame: &[u8]| {
            update(
                &mut prev,
                &mut shown,
                frame,
                w * 4,
                (w, h),
                (0, 0, w, h),
                bgrx,
            )
        };
        // the first frame, with nothing before it, goes out whole
        assert_eq!(show(&old), Some((0, 0, w, h)));
        assert_eq!(show(&old), None);
        let mut new = old.clone();
        new[(3 * w + 5) * 4] = 0; // (5, 3)
        new[(5 * w + 9) * 4 + 2] = 0; // (9, 5)
        // 32-bit rows: any column is on a 4-byte boundary
        assert_eq!(show(&new), Some((5, 3, 10, 6)));
    }

    // Kindle's X server has one 8-bit StaticGray visual: a pixel is one byte of gray. Rows of
    // 4-byte pixels were refused (BadLength), so the window stayed blank.
    #[test]
    fn an_8_bit_gray_window_gets_one_byte_per_pixel() {
        // one row: white, red (BGRX), then 4 bytes of stride padding
        let frame = [255, 255, 255, 0, 0, 0, 255, 0];
        let rows = |invert| {
            let mut row = [0u8; 2];
            convert(&frame, &mut row, PixelFormat::Gray8 { invert });
            row
        };
        assert_eq!(rows(false), [255, 76]);
        assert_eq!(rows(true), [0, 179]);
    }
}
