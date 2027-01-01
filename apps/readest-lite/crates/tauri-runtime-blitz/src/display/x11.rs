//! `BLITZ_TAURI_WINDOW=1|gray`: an X11 window (XWayland works), so a person can use the page on a
//! computer, and the Kindle's screen. Mouse clicks become pointer events at the same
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
    Gcontext, ImageFormat, PropMode, Screen, Window, WindowClass,
};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

use super::{Input, PixelFormat, Rect};

pub(super) struct X11 {
    conn: Arc<RustConnection>,
    target: Target,
    pub size: (u16, u16),
}

impl X11 {
    /// `BLITZ_TAURI_WM_NAME` replaces the window title: Kindle's window manager places a window by its
    /// title (`L:A_N:application_ID:<id>_PC:N_O:U` is a full-screen application with no Kindle bars).
    /// `last` holds the frame to redraw on Expose. Returns the format the window takes its pixels in.
    pub fn open(
        w: u16,
        h: u16,
        title: &str,
        gray: bool,
        last: Arc<Mutex<Vec<u8>>>,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Result<(Self, PixelFormat), Box<dyn std::error::Error>> {
        let wm_name = std::env::var("BLITZ_TAURI_WM_NAME").ok();
        let (conn, screen_num) = RustConnection::connect(None)?;
        let conn = Arc::new(conn);
        let screen = &conn.setup().roots[screen_num];
        let (w, h) = window_size((w, h), screen, wm_name.is_some());
        let title = wm_name.unwrap_or_else(|| title.into());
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
        let screen = Self {
            conn: conn.clone(),
            target,
            size: (w, h),
        };
        let (cw, ch) = (f32::from(w), f32::from(h));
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
        Ok((screen, format))
    }

    /// Sends a box of `rows` (the window's pixels) to the window.
    pub fn put(&self, rows: &[u8], rect: Rect) -> Result<(), Box<dyn std::error::Error>> {
        put(&self.conn, self.target, rows, rect)
    }
}

/// The size of the window: a device's (it has a title for the window manager) is the whole screen as
/// the X server has it now. `/sys/class/graphics/fb0/modes` can't tell: it lists every mode the screen
/// has been in, so a Kindle Oasis, which turns, can have 1680x1264 first there while it is upright.
fn window_size(asked: (u16, u16), screen: &Screen, whole_screen: bool) -> (u16, u16) {
    if whole_screen {
        (screen.width_in_pixels, screen.height_in_pixels)
    } else {
        asked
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
    use super::{Input, key_name, page_turn, pointer_input, window_size};
    use x11rb::protocol::Event;
    use x11rb::protocol::xproto::{
        BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ButtonPressEvent, KeyButMask, KeyPressEvent,
        MotionNotifyEvent, Screen,
    };

    // Reported on a Kindle Oasis: the right side was cut off, the keyboard's K with it, as a window
    // 1680 wide is on a screen of 1264.
    #[test]
    fn a_device_s_window_is_the_size_of_its_screen() {
        let screen = Screen {
            width_in_pixels: 1264,
            height_in_pixels: 1680,
            ..Default::default()
        };
        assert_eq!(window_size((1680, 1264), &screen, true), (1264, 1680));
        assert_eq!(window_size((800, 600), &screen, false), (800, 600));
    }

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
}
