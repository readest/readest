//! `BLITZ_TAURI_WINDOW=qtfb`: a window of AppLoad, the launcher that runs apps on a reMarkable. AppLoad
//! starts an app with the window's number in `QTFB_KEY`. Over a Unix socket the app names that window,
//! gets shared memory for its pixels, says which box of them changed (AppLoad refreshes that part of the
//! e-ink), and is told of touches, the pen and keys.
//!
//! The messages are C structs in native byte order (AppLoad's src/qtfb/common.h): a type byte, then a
//! union aligned to its widest member, 4 bytes from the app and a `size_t` from AppLoad.
use std::error::Error;
use std::fs::OpenOptions;
use std::io;
use std::mem::{size_of, zeroed};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use blitz_qjs_script::eline;
use memmap2::MmapMut;

use super::{Input, Rect};

const SOCKET: &str = "/tmp/qtfb.sock";

// message types
const UPDATE: u8 = 1;
const CUSTOM_INITIALIZE: u8 = 2;
const USER_INPUT: u8 = 4;
const REQUEST_FULL_REFRESH: u8 = 6;

/// 32 bits per pixel, R G B A in memory.
const RGBA8888: u8 = 2;
const UPDATE_PARTIAL: i32 = 1;

type ToAppLoad = [u8; 24];
/// Where the union starts in AppLoad's messages, and their whole size.
const AT: usize = size_of::<usize>();
const FROM_APPLOAD: usize = if AT == 8 { 32 } else { 24 };

fn message(kind: u8, ints: &[i32]) -> ToAppLoad {
    let mut m = [0; 24];
    m[0] = kind;
    for (i, v) in ints.iter().enumerate() {
        m[4 + i * 4..][..4].copy_from_slice(&v.to_ne_bytes());
    }
    m
}

fn initialize(key: i32, w: u16, h: u16) -> ToAppLoad {
    let mut m = message(CUSTOM_INITIALIZE, &[key]);
    m[8] = RGBA8888;
    m[10..12].copy_from_slice(&w.to_ne_bytes());
    m[12..14].copy_from_slice(&h.to_ne_bytes());
    m
}

fn int(m: &[u8], at: usize) -> i32 {
    i32::from_ne_bytes(m[at..at + 4].try_into().unwrap())
}

pub(super) struct Qtfb {
    socket: OwnedFd,
    pixels: Mutex<MmapMut>,
    w: usize,
    h: usize,
}

impl Qtfb {
    /// Closes the app when AppLoad has no window for it: it would run on unseen, with nothing to stop it.
    pub fn open(
        w: u16,
        h: u16,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Result<Self, Box<dyn Error>> {
        let window = || {
            let key = std::env::var("QTFB_KEY").map_err(
                |_| "QTFB_KEY is unset: start the app from AppLoad, with \"qtfb\": true",
            )?;
            Self::start(connect(SOCKET)?, key.parse()?, w, h)
        };
        match window() {
            Ok((q, input)) => {
                std::thread::spawn(move || listen(&input, on_input));
                Ok(q)
            }
            Err(e) => {
                eline!("BLITZ_TAURI_WINDOW: no AppLoad window: {e}");
                on_input(Input::Close);
                Err(e)
            }
        }
    }

    /// Takes the window `key`. Returns a second handle of the socket too, for its input.
    fn start(socket: OwnedFd, key: i32, w: u16, h: u16) -> Result<(Self, OwnedFd), Box<dyn Error>> {
        send(&socket, &initialize(key, w, h))?;
        let mut m = [0; FROM_APPLOAD];
        // AppLoad hangs up on a window or format it can't serve
        if recv(&socket, &mut m)? < AT + 4 {
            return Err("AppLoad closed the connection".into());
        }
        let shm = format!("/dev/shm/qtfb_{}", int(&m, AT));
        let file = OpenOptions::new().read(true).write(true).open(shm)?;
        // SAFETY: AppLoad only reads the memory; a frame it reads half-written shows torn until the
        // update that follows.
        let pixels = unsafe { MmapMut::map_mut(&file)? };
        let (w, h) = (usize::from(w), usize::from(h));
        if pixels.len() < w * h * 4 {
            return Err(format!("AppLoad gave {} bytes for {w}x{h}", pixels.len()).into());
        }
        let input = socket.try_clone()?;
        let pixels = Mutex::new(pixels);
        Ok((
            Self {
                socket,
                pixels,
                w,
                h,
            },
            input,
        ))
    }

    /// Copies a box of `rows` (the window's pixels) to AppLoad and has it refreshed.
    pub fn put(&self, rows: &[u8], (x0, y0, x1, y1): Rect) -> Result<(), Box<dyn Error>> {
        let mut pixels = self.pixels.lock().unwrap();
        for y in y0..y1 {
            let span = (y * self.w + x0) * 4..(y * self.w + x1) * 4;
            pixels[span.clone()].copy_from_slice(&rows[span]);
        }
        let [x, y, w, h] = [x0, y0, x1 - x0, y1 - y0].map(|v| v as i32);
        send(
            &self.socket,
            &message(UPDATE, &[UPDATE_PARTIAL, x, y, w, h]),
        )?;
        Ok(())
    }
}

/// E-ink keeps a shadow of what it showed until a full refresh, and AppLoad asks for none when a
/// window goes: the library's covers stayed on the tablet's own screens. So the window turns white and
/// is refreshed whole before it goes. A refresh asked for before the white is on the screen comes too
/// early, and AppLoad drops one with its window: hence the waits, as long as timj91's port for the
/// reMarkable found them to take on a Paper Pro.
impl Drop for Qtfb {
    fn drop(&mut self) {
        self.pixels.lock().unwrap().fill(0xff);
        let all = [UPDATE_PARTIAL, 0, 0, self.w as i32, self.h as i32];
        for (kind, ints, ms) in [(UPDATE, &all[..], 400), (REQUEST_FULL_REFRESH, &[], 1200)] {
            // it fails once AppLoad has closed the window
            if send(&self.socket, &message(kind, ints)).is_err() {
                return;
            }
            std::thread::sleep(Duration::from_millis(ms));
        }
    }
}

/// Hands AppLoad's input to `on_input`, and `Close` once AppLoad hangs up.
fn listen(socket: &OwnedFd, on_input: impl Fn(Input)) {
    let mut pointer = Pointer::default();
    let mut m = [0; FROM_APPLOAD];
    while let Ok(n) = recv(socket, &mut m) {
        if n == 0 {
            break;
        }
        if m[0] == USER_INPUT && n >= AT + 16 {
            let [kind, id, x, y] = [0, 4, 8, 12].map(|o| int(&m, AT + o));
            match kind {
                KEY_PRESS => {
                    if let Some(name) = key_name(x) {
                        on_input(Input::Key(name));
                    }
                }
                _ => pointer.input([kind, id, x, y], Instant::now(), &on_input),
            }
        }
    }
    on_input(Input::Close);
}

const KEY_PRESS: i32 = 0x30;

/// A key of the tablet's keyboard cover or an older model's page buttons (Qt's codes), by its name in
/// the DOM: the keys the X11 window takes.
fn key_name(key: i32) -> Option<&'static str> {
    Some(match key {
        0x20 => " ",
        0x0100_0012 => "ArrowLeft",
        0x0100_0013 => "ArrowUp",
        0x0100_0014 => "ArrowRight",
        0x0100_0015 => "ArrowDown",
        0x0100_0016 => "PageUp",
        0x0100_0017 => "PageDown",
        _ => return None,
    })
}

/// Follows one finger, or the pen: the page takes a single pointer, so whatever touches the screen
/// while one is down (a palm, a second finger) is left out until it lifts.
#[derive(Default)]
struct Pointer {
    held: Option<Held>,
    /// Whether the pen is down, also when the page has a finger instead.
    pen_down: bool,
    pen_lifted: Option<Instant>,
    /// The touches of the hand with the pen, each with its number and place, until they lift.
    hand: Vec<(i32, (f32, f32))>,
}

#[derive(Clone, Copy)]
struct Held {
    /// Touch or pen, and its number.
    who: (i32, i32),
    at: (f32, f32),
    heard: Instant,
    stage: Stage,
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    /// The page has its press.
    Down,
    /// It landed at the top edge, where a pull down is AppLoad's: the page isn't told yet.
    Edge,
    /// It is AppLoad's pull down.
    AppLoads,
}

const TOUCH: i32 = 0x10;
const PEN: i32 = 0x20;

/// A finger pulled down from this far off the top opens AppLoad's bar, with its close button; the page
/// took the same pull for a swipe to the chapter before.
const EDGE: f32 = 100.0;
/// How far a finger at the edge moves before it is no tap.
const SLOP: f32 = 24.0;

/// Whether a finger from the top edge is pulled down, and so AppLoad's.
fn pulls_down(from: (f32, f32), to: (f32, f32)) -> bool {
    let down = to.1 - from.1;
    down >= SLOP && down >= (to.0 - from.0).abs()
}

/// AppLoad 0.6.0 doesn't say when a gesture of the tablet's took a finger over, and drops messages an
/// app is slow to read. A finger silent this long makes way for the next one, or no touch would reach
/// the page again. The pen doesn't: held still to select a word, it would make way for a palm.
const SILENT: Duration = Duration::from_secs(1);

/// A touch that lands this soon after the pen lifted is the hand with the pen: it took away the
/// selection just made, and a slide of it with no text selected turned the page.
const HAND: Duration = Duration::from_secs(1);

impl Pointer {
    /// Whether a touch is the hand's: it landed while the pen was down or just after, and hasn't lifted.
    fn is_hand(&mut self, action: i32, id: i32, at: (f32, f32), now: Instant) -> bool {
        let known = self.hand.iter().position(|h| h.0 == id);
        let known = known.map(|i| self.hand.swap_remove(i).1);
        let hand = match action {
            // pressed again where it rests, or a new touch
            0 => {
                known == Some(at)
                    || self.pen_down
                    || self.pen_lifted.is_some_and(|t| now - t < HAND)
            }
            _ => known.is_some(),
        };
        if hand && action != 1 {
            self.hand.push((id, at));
        }
        hand
    }

    fn input(&mut self, [kind, id, x, y]: [i32; 4], now: Instant, on_input: &impl Fn(Input)) {
        // the low bits: press, release, move
        let (source, action) = (kind & !0xf, kind & 0xf);
        if !matches!(source, TOUCH | PEN) {
            return;
        }
        let send = |(x, y): (f32, f32), down| on_input(Input::Pointer { x, y, down });
        let (who, at) = ((source, id), (x as f32, y as f32));
        // a finger that slid off the window is reported at 0, 0
        let off = (x, y) == (0, 0);
        if source == PEN {
            self.pen_down = action != 1;
            if action == 1 {
                self.pen_lifted = Some(now);
            }
        }
        // the page was told of a finger it has, so it hears of its lift too
        let held = self.held.is_some_and(|d| d.who == who);
        if source == TOUCH && !held && self.is_hand(action, id, at, now) {
            return;
        }
        match (action, &mut self.held) {
            // AppLoad 0.6.0 sends a resting finger as pressed again when another one moves
            (0, Some(d)) if d.who == who && d.at == at => d.heard = now,
            (0, d)
                if d.is_none_or(|d| d.who == who || d.who.0 == TOUCH && now - d.heard > SILENT) =>
            {
                if let Some(d) = d
                    && d.stage == Stage::Down
                {
                    send(d.at, false);
                }
                let edge = source == TOUCH && at.1 < EDGE;
                *d = Some(Held {
                    who,
                    at,
                    heard: now,
                    stage: if edge { Stage::Edge } else { Stage::Down },
                });
                if !edge {
                    send(at, true);
                }
            }
            (1, Some(d)) if d.who == who => {
                let held = *d;
                self.held = None;
                match held.stage {
                    Stage::Down => send(if off { held.at } else { at }, false),
                    Stage::Edge if !off && !pulls_down(held.at, at) => {
                        send(held.at, true);
                        send(at, false);
                    }
                    _ => {}
                }
            }
            (2, Some(d)) if d.who == who => {
                d.heard = now;
                if off || at == d.at || d.stage == Stage::AppLoads {
                    return;
                }
                if d.stage == Stage::Edge {
                    if pulls_down(d.at, at) {
                        d.stage = Stage::AppLoads;
                        return;
                    }
                    if (at.0 - d.at.0).abs().max((at.1 - d.at.1).abs()) < SLOP {
                        return;
                    }
                    d.stage = Stage::Down;
                    send(d.at, true);
                }
                d.at = at;
                on_input(Input::Move { x: at.0, y: at.1 });
            }
            _ => {}
        }
    }
}

/// std's Unix sockets are streams or datagrams; AppLoad's is SOCK_SEQPACKET.
fn connect(path: &str) -> io::Result<OwnedFd> {
    // SAFETY: plain socket calls; the address is zeroed and the path fits with its end byte.
    unsafe {
        let fd = libc::socket(libc::AF_UNIX, libc::SOCK_SEQPACKET | libc::SOCK_CLOEXEC, 0);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let socket = OwnedFd::from_raw_fd(fd);
        let mut addr: libc::sockaddr_un = zeroed();
        addr.sun_family = libc::AF_UNIX as libc::sa_family_t;
        for (d, s) in addr.sun_path.iter_mut().zip(path.bytes()) {
            *d = s as libc::c_char;
        }
        let len = size_of::<libc::sockaddr_un>() as libc::socklen_t;
        if libc::connect(fd, (&raw const addr).cast(), len) < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(socket)
    }
}

fn send(socket: &OwnedFd, m: &[u8]) -> io::Result<()> {
    // SAFETY: the buffer outlives the call.
    let n = unsafe {
        libc::send(
            socket.as_raw_fd(),
            m.as_ptr().cast(),
            m.len(),
            libc::MSG_NOSIGNAL,
        )
    };
    if n < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// One message; 0 when AppLoad hung up.
fn recv(socket: &OwnedFd, m: &mut [u8]) -> io::Result<usize> {
    loop {
        // SAFETY: the buffer outlives the call.
        let n = unsafe { libc::recv(socket.as_raw_fd(), m.as_mut_ptr().cast(), m.len(), 0) };
        if n >= 0 {
            return Ok(n as usize);
        }
        let e = io::Error::last_os_error();
        if e.kind() != io::ErrorKind::Interrupted {
            return Err(e);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::os::fd::{FromRawFd, OwnedFd};
    use std::sync::mpsc::channel;
    use std::time::{Duration, Instant};

    use super::{AT, FROM_APPLOAD, Pointer, Qtfb, initialize, int, listen, message, recv, send};
    use crate::display::Input;

    /// A message from AppLoad: its type, then ints from where its union starts.
    fn from_appload(kind: u8, ints: &[i32]) -> [u8; FROM_APPLOAD] {
        let mut m = [0; FROM_APPLOAD];
        m[0] = kind;
        for (i, v) in ints.iter().enumerate() {
            m[AT + i * 4..][..4].copy_from_slice(&v.to_ne_bytes());
        }
        m
    }

    fn at(x: f32, y: f32, down: bool) -> Input {
        Input::Pointer { x, y, down }
    }

    // The offsets are those a C++ compiler gives AppLoad's structs.
    #[test]
    fn messages_are_laid_out_as_appload_reads_them() {
        let m = initialize(7, 1620, 2160);
        assert_eq!((m[0], m[8]), (2, 2));
        assert_eq!(m[4..8], 7i32.to_ne_bytes());
        assert_eq!(m[10..12], 1620u16.to_ne_bytes());
        assert_eq!(m[12..14], 2160u16.to_ne_bytes());
        let m = message(1, &[1, 10, 20, 30, 40]);
        assert_eq!(m[20..24], 40i32.to_ne_bytes());
    }

    /// A window of 4 by 3 pixels with its input, AppLoad's end of the socket, and its shared memory.
    fn window(number: i32) -> (Qtfb, OwnedFd, OwnedFd, String) {
        let (app, appload) = unsafe {
            let mut fds = [0; 2];
            assert_eq!(
                libc::socketpair(libc::AF_UNIX, libc::SOCK_SEQPACKET, 0, fds.as_mut_ptr()),
                0
            );
            fds.map(|fd| OwnedFd::from_raw_fd(fd)).into()
        };
        let shm = format!("/dev/shm/qtfb_{number}");
        std::fs::write(&shm, [255; 4 * 3 * 4]).unwrap();
        // AppLoad's answer waits in the socket for the app's first message
        send(&appload, &from_appload(0, &[number])).unwrap();
        let opened = Qtfb::start(app, 7, 4, 3);
        let mut m = [0; 24];
        assert_eq!(recv(&appload, &mut m).unwrap(), 24);
        assert_eq!(m, initialize(7, 4, 3));
        let (window, input) = opened.unwrap();
        (window, input, appload, shm)
    }

    #[test]
    fn a_window_shows_the_box_that_changed_and_passes_its_input_on() {
        let (window, input, appload, shm) = window(std::process::id() as i32);
        let mut m = [0; 24];
        window.put(&[9; 4 * 3 * 4], (1, 1, 3, 2)).unwrap();
        recv(&appload, &mut m).unwrap();
        let update = [4, 8, 12, 16, 20].map(|o| int(&m, o));
        assert_eq!((m[0], update), (1, [1, 1, 1, 2, 1]));
        let mut shown = [255; 4 * 3 * 4];
        shown[(4 + 1) * 4..(4 + 3) * 4].fill(9);
        assert_eq!(std::fs::read(&shm).unwrap(), shown);
        std::fs::remove_file(&shm).unwrap();

        for ints in [
            [0x10, 5, 2, 200],
            [0x11, 5, 2, 200],
            [0x30, 0, 0x0100_0017, 0], // Page Down
            [0x31, 0, 0x0100_0017, 0],
        ] {
            send(&appload, &from_appload(4, &ints)).unwrap();
        }
        drop(appload);
        let (tx, rx) = channel();
        listen(&input, move |i| tx.send(i).unwrap());
        assert_eq!(
            rx.iter().collect::<Vec<_>>(),
            [
                at(2.0, 200.0, true),
                at(2.0, 200.0, false),
                Input::Key("PageDown"),
                Input::Close
            ]
        );
    }

    // Without a full refresh of the white window, the library's covers stay as a shadow on the
    // tablet's own screens.
    #[test]
    fn a_window_that_closes_goes_white_and_is_refreshed_whole() {
        let (window, input, appload, shm) = window(-(std::process::id() as i32));
        window.put(&[9; 4 * 3 * 4], (0, 0, 4, 3)).unwrap();
        drop(window);
        drop(input);
        let shown = std::fs::read(&shm).unwrap();
        std::fs::remove_file(&shm).unwrap();
        assert_eq!(shown, [255; 4 * 3 * 4]);
        let mut sent = Vec::new();
        let mut m = [0; 24];
        while recv(&appload, &mut m).unwrap() > 0 {
            sent.push((m[0], [4, 8, 12, 16, 20].map(|o| int(&m, o))));
        }
        let all = (1, [1, 0, 0, 4, 3]);
        assert_eq!(sent, [all, all, (6, [0; 5])]);
    }

    /// Not an input: two seconds pass.
    const WAIT: i32 = -1;

    fn inputs(events: &[(i32, i32, i32, i32)]) -> Vec<Input> {
        let (seen, mut pointer) = (RefCell::new(Vec::new()), Pointer::default());
        let mut now = Instant::now();
        for &(kind, id, x, y) in events {
            if kind == WAIT {
                now += Duration::from_secs(2);
                continue;
            }
            pointer.input([kind, id, x, y], now, &|i| seen.borrow_mut().push(i));
        }
        seen.into_inner()
    }

    #[test]
    fn a_drag_is_a_press_moves_and_a_release() {
        assert_eq!(
            inputs(&[
                (0x10, 3, 800, 919),
                (0x12, 3, 798, 880),
                (0x12, 3, 798, 880),
                (0x11, 3, 792, 700)
            ]),
            [
                at(800.0, 919.0, true),
                Input::Move { x: 798.0, y: 880.0 },
                at(792.0, 700.0, false)
            ]
        );
    }

    #[test]
    fn a_second_finger_or_a_palm_under_the_pen_is_left_out() {
        assert_eq!(
            inputs(&[
                (0x20, 0, 100, 100),
                (0x10, 0, 900, 900),
                (0x12, 0, 910, 900),
                (0x11, 0, 910, 900),
                (0x21, 0, 120, 100)
            ]),
            [at(100.0, 100.0, true), at(120.0, 100.0, false)]
        );
    }

    // A pen held still selects a word. A finger's silence would hand the page over.
    #[test]
    fn a_palm_does_not_take_over_from_a_pen_held_still() {
        assert_eq!(
            inputs(&[
                (0x20, 0, 100, 220),
                (WAIT, 0, 0, 0),
                (0x10, 0, 900, 900),
                (0x11, 0, 900, 900),
                (0x21, 0, 100, 220)
            ]),
            [at(100.0, 220.0, true), at(100.0, 220.0, false)]
        );
    }

    // The hand comes down as the pen lifts from a selection, and took the selection away.
    #[test]
    fn a_hand_right_after_the_pen_is_left_out_until_it_lifts() {
        assert_eq!(
            inputs(&[
                (0x20, 0, 100, 220),
                (0x21, 0, 120, 220),
                (0x10, 0, 900, 900),
                (0x10, 1, 950, 990),
                (0x12, 0, 850, 900),
                (WAIT, 0, 0, 0),
                (0x10, 1, 950, 990),
                (0x12, 0, 800, 900),
                (0x11, 0, 800, 900),
                (0x11, 1, 950, 990),
                (0x10, 0, 800, 900),
                (0x11, 0, 800, 900)
            ]),
            [
                at(100.0, 220.0, true),
                at(120.0, 220.0, false),
                at(800.0, 900.0, true),
                at(800.0, 900.0, false)
            ]
        );
    }

    #[test]
    fn a_hand_that_came_down_under_the_pen_stays_left_out() {
        assert_eq!(
            inputs(&[
                (0x20, 0, 100, 220),
                (0x10, 0, 900, 900),
                (0x21, 0, 100, 220),
                (WAIT, 0, 0, 0),
                (0x10, 0, 900, 900),
                (0x12, 0, 800, 900),
                (0x11, 0, 800, 900)
            ]),
            [at(100.0, 220.0, true), at(100.0, 220.0, false)]
        );
    }

    #[test]
    fn a_finger_counts_after_a_hand_whose_release_was_lost() {
        assert_eq!(
            inputs(&[
                (0x20, 0, 100, 220),
                (0x21, 0, 100, 220),
                (0x10, 0, 900, 900),
                (WAIT, 0, 0, 0),
                (0x10, 0, 500, 500),
                (0x11, 0, 500, 500)
            ]),
            [
                at(100.0, 220.0, true),
                at(100.0, 220.0, false),
                at(500.0, 500.0, true),
                at(500.0, 500.0, false)
            ]
        );
    }

    #[test]
    fn a_hand_under_a_pen_the_page_did_not_take_is_left_out() {
        assert_eq!(
            inputs(&[
                (0x10, 1, 500, 500),
                (0x20, 0, 100, 220),
                (0x11, 1, 500, 500),
                (0x10, 0, 900, 900),
                (0x12, 0, 800, 900),
                (0x21, 0, 100, 220),
                (0x11, 0, 800, 900)
            ]),
            [at(500.0, 500.0, true), at(500.0, 500.0, false)]
        );
    }

    // The page was told of this finger, so it has to hear of its lift.
    #[test]
    fn a_finger_that_was_down_before_the_pen_still_lifts() {
        assert_eq!(
            inputs(&[
                (0x10, 1, 500, 500),
                (0x20, 0, 100, 220),
                (0x21, 0, 100, 220),
                (0x10, 1, 500, 500),
                (0x11, 1, 500, 500)
            ]),
            [at(500.0, 500.0, true), at(500.0, 500.0, false)]
        );
    }

    // AppLoad reports a finger that left the window at 0, 0: a drag there would end in the corner.
    #[test]
    fn a_finger_that_slides_off_lifts_where_it_was_last_seen() {
        assert_eq!(
            inputs(&[(0x10, 1, 1600, 500), (0x12, 1, 0, 0), (0x11, 1, 0, 0)]),
            [at(1600.0, 500.0, true), at(1600.0, 500.0, false)]
        );
    }

    #[test]
    fn a_press_after_a_lost_release_lifts_the_finger_first() {
        assert_eq!(
            inputs(&[(0x10, 1, 10, 220), (0x10, 1, 30, 240)]),
            [
                at(10.0, 220.0, true),
                at(10.0, 220.0, false),
                at(30.0, 240.0, true)
            ]
        );
    }

    // AppLoad 0.6.0 reports a finger that rests as pressed again whenever a second one moves.
    #[test]
    fn a_resting_finger_pressed_again_is_not_a_click() {
        assert_eq!(
            inputs(&[
                (0x10, 1, 10, 220),
                (0x10, 1, 10, 220),
                (0x10, 2, 500, 500),
                (0x11, 1, 10, 220)
            ]),
            [at(10.0, 220.0, true), at(10.0, 220.0, false)]
        );
    }

    // AppLoad 0.6.0 says nothing when a gesture of the tablet's takes the finger over.
    #[test]
    fn a_finger_never_lifted_makes_way_for_the_next() {
        assert_eq!(
            inputs(&[(0x10, 1, 10, 220), (WAIT, 0, 0, 0), (0x10, 2, 30, 240)]),
            [
                at(10.0, 220.0, true),
                at(10.0, 220.0, false),
                at(30.0, 240.0, true)
            ]
        );
    }

    // Pulled down from the top edge, AppLoad shows its bar; the page went to the chapter before.
    #[test]
    fn a_pull_down_from_the_top_edge_is_apploads() {
        assert_eq!(
            inputs(&[
                (0x10, 1, 800, 20),
                (0x12, 1, 802, 60),
                (0x12, 1, 802, 300),
                (0x11, 1, 802, 310)
            ]),
            []
        );
    }

    // AppLoad drops messages when its socket is full, the moves of a pull among them.
    #[test]
    fn a_pull_down_whose_moves_were_lost_is_apploads() {
        assert_eq!(inputs(&[(0x10, 1, 800, 20), (0x11, 1, 802, 310)]), []);
    }

    #[test]
    fn a_tap_or_a_sideways_drag_at_the_top_edge_is_the_pages() {
        assert_eq!(
            inputs(&[(0x10, 1, 50, 40), (0x12, 1, 53, 44), (0x11, 1, 53, 44)]),
            [at(50.0, 40.0, true), at(53.0, 44.0, false)]
        );
        assert_eq!(
            inputs(&[(0x10, 1, 50, 40), (0x12, 1, 150, 44), (0x11, 1, 150, 44)]),
            [
                at(50.0, 40.0, true),
                Input::Move { x: 150.0, y: 44.0 },
                at(150.0, 44.0, false)
            ]
        );
    }
}
