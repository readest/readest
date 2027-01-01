//! `BLITZ_TAURI_WINDOW=fbink`: an e-ink screen that no window system runs, as on a Kobo once its own
//! software is stopped. FBInk knows each model's screen: its size and pixels, how the panel is asked to
//! refresh, and how the touch panel lies. The touches and buttons come from `/dev/input` (`evdev.rs`).
//!
//! Nobody else puts the device to sleep then. `BLITZ_TAURI_SLEEP` names the program that does, run with
//! `off` (front light and radio), `sleep` (returns once awake) and `on`.
use std::error::Error;
use std::os::fd::RawFd;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use blitz_qjs_script::eline;
use image::{Rgba, RgbaImage, imageops};

use super::evdev::{Event, Panel, Power, Touch, Turn};
use super::{Input, PixelFormat, Rect, convert};

#[allow(warnings)]
mod sys {
    include!(concat!(env!("OUT_DIR"), "/fbink.rs"));
}

/// Nobody touched the device for this long: it sleeps, as Kobo's own software does.
const IDLE: Duration = Duration::from_secs(15 * 60);
/// Kobos also wake up by themselves. One that nobody asked to wake goes back to sleep after this.
const UNASKED: Duration = Duration::from_secs(15);
/// The kernel hangs when it is sent to sleep right after it was told that sleep is coming.
const SETTLE: Duration = Duration::from_secs(2);

/// Every update leaves a trace of what was there. The flash of a full one clears them: one page in
/// this many, KOReader's default.
const FLASH_EVERY: u32 = 6;

#[derive(Clone)]
pub(super) struct Fbink(Arc<Mutex<Screen>>);

struct Screen {
    fd: RawFd,
    config: sys::FBInkConfig,
    /// The framebuffer, which stays mapped as long as the process runs.
    memory: &'static mut [u8],
    /// Bytes from one of its rows to the next, and where in it the page starts.
    stride: usize,
    origin: (usize, usize),
    /// The page.
    size: (usize, usize),
    format: PixelFormat,
    /// What the sides of a refreshed box are multiples of.
    step: usize,
    pages: u32,
    asleep: bool,
}

/// A screen opened: its pixels, the page's size, and the device's pixels per page pixel.
pub(super) struct Opened {
    pub screen: Fbink,
    pub format: PixelFormat,
    pub size: (usize, usize),
    pub scale: f32,
}

/// 150 page pixels an inch, to a quarter: 2 on a 300 dpi screen, as on a Kindle.
fn scale(dpi: u16) -> f32 {
    (f32::from(dpi) / 150.0 * 4.0).round().max(4.0) / 4.0
}

/// A side of a box, two pixels long at least: FBInk refreshes no thinner one, as some drivers hang on it.
fn thick(from: usize, to: usize, end: usize) -> (usize, usize) {
    match to - from {
        1 if to < end => (from, to + 1),
        1 => (from - 1, to),
        _ => (from, to),
    }
}

/// A side of a box, grown to multiples of `step`.
fn stepped(from: usize, to: usize, end: usize, step: usize) -> (usize, usize) {
    (from / step * step, to.next_multiple_of(step).min(end))
}

fn pixel_format(state: &sys::FBInkState) -> Option<PixelFormat> {
    Some(match state.pixel_format {
        sys::FBINK_PXFMT_Y8 => PixelFormat::Gray8 {
            invert: state.inverted_grayscale,
        },
        sys::FBINK_PXFMT_BGRA | sys::FBINK_PXFMT_BGR32 => PixelFormat::Bgra,
        sys::FBINK_PXFMT_RGBA | sys::FBINK_PXFMT_RGB32 => PixelFormat::Rgba,
        _ => return None,
    })
}

impl Fbink {
    /// `shown` is the page as last put, to show again after sleep. Closes the app when the screen can't
    /// be opened: it would run on unseen, with nothing to stop it.
    pub fn open(
        shown: Arc<Mutex<Vec<u8>>>,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Result<Opened, Box<dyn Error>> {
        match Self::start() {
            Ok((opened, panel, devices)) => {
                let screen = opened.screen.clone();
                std::thread::spawn(move || screen.listen(&panel, devices, &shown, on_input));
                Ok(opened)
            }
            Err(e) => {
                eline!("BLITZ_TAURI_WINDOW: no e-ink screen: {e}");
                on_input(Input::Close);
                Err(e)
            }
        }
    }

    fn start() -> Result<(Opened, Panel, Devices), Box<dyn Error>> {
        // SAFETY: plain C structs of numbers, for which FBInk takes zero as its defaults, and calls in
        // the order its header asks for. The framebuffer stays mapped, as nothing closes it.
        let (fd, config, state, memory) = unsafe {
            let config = sys::FBInkConfig {
                is_quiet: true,
                ..std::mem::zeroed()
            };
            let fd = sys::fbink_open();
            if fd < 0 || sys::fbink_init(fd, &config) < 0 {
                return Err("FBInk can't open the framebuffer".into());
            }
            let mut state = std::mem::zeroed();
            sys::fbink_get_state(&config, &mut state);
            let mut size = 0;
            let memory = sys::fbink_get_fb_pointer(fd, &mut size);
            if memory.is_null() {
                return Err("FBInk can't map the framebuffer".into());
            }
            let memory = std::slice::from_raw_parts_mut(memory, size);
            (fd, config, state, memory)
        };
        let text = |s: &[std::ffi::c_char]| {
            let s = s.iter().take_while(|c| **c != 0).map(|c| *c as u8);
            String::from_utf8_lossy(&s.collect::<Vec<_>>()).into_owned()
        };
        // for the reports of models we don't have
        eline!(
            "screen: {} ({}, {}) {}x{} at {} dpi, {} bits a pixel in format {}",
            text(&state.device_name),
            text(&state.device_codename),
            state.device_id,
            state.view_width,
            state.view_height,
            state.screen_dpi,
            state.bpp,
            state.pixel_format,
        );
        let format = pixel_format(&state).ok_or("a pixel format Lite doesn't draw")?;
        let size = (state.view_width as usize, state.view_height as usize);
        // the offset only serves FBInk's own rows of text
        let top = state.view_vert_origin - state.view_vert_offset;
        let origin = (state.view_hori_origin.into(), top.into());
        let stride = state.scanline_stride as usize;
        if memory.len() < (origin.1 + size.1) * stride {
            return Err(format!("{} bytes for {size:?}", memory.len()).into());
        }
        let panel = Panel {
            swap: state.touch_swap_axes,
            mirror: (state.touch_mirror_x, state.touch_mirror_y),
            size: (state.screen_width as i32, state.screen_height as i32),
            origin: (origin.0 as i32, origin.1 as i32),
        };
        let opened = Opened {
            screen: Self(Arc::new(Mutex::new(Screen {
                fd,
                config,
                memory,
                stride,
                origin,
                size,
                format,
                // a MediaTek Kobo's driver leaves out the last row or column of some boxes; KOReader
                // refreshes larger ones there
                step: if state.is_mtk { 16 } else { 1 },
                pages: 0,
                asleep: false,
            }))),
            format,
            size,
            scale: scale(state.screen_dpi),
        };
        Ok((opened, panel, Devices::scan()?))
    }

    /// Copies a box of `rows` (the page's pixels) to the screen and has it refreshed.
    pub fn put(&self, rows: &[u8], rect: Rect) -> Result<(), Box<dyn Error>> {
        let mut s = self.0.lock().unwrap();
        // the page shows when the device wakes
        if s.asleep { Ok(()) } else { s.put(rows, rect) }
    }

    /// Hands touches and page buttons to `on_input`, and puts the device to sleep and wakes it.
    fn listen(
        &self,
        panel: &Panel,
        mut devices: Devices,
        shown: &Mutex<Vec<u8>>,
        on_input: impl Fn(Input),
    ) {
        let sleeper = std::env::var_os("BLITZ_TAURI_SLEEP");
        let (mut touch, mut power) = (Touch::default(), Power::default());
        while let Some(heard) = devices.read(IDLE) {
            let mut sleep = heard.is_empty();
            if sleep {
                power.idle();
            }
            for (touches, e) in heard {
                match power.event(e) {
                    Some(turn) => sleep = turn == Turn::Sleep,
                    None => {
                        if let Some(name) = e.page_key() {
                            on_input(Input::Key(name));
                        } else if touches {
                            touch.event(e, panel, &on_input);
                        }
                    }
                }
            }
            if let Some(program) = sleeper.as_ref().filter(|_| sleep) {
                touch.cancel(panel, &on_input);
                let run = |verb| {
                    if let Err(e) = Command::new(program).arg(verb).status() {
                        eline!("BLITZ_TAURI_SLEEP: {e}");
                    }
                };
                let picture = crate::SLEEP_PICTURE.get().and_then(|name| name());
                self.0.lock().unwrap().sleep(picture.as_deref());
                run("off");
                // a key pressed meanwhile is read before the device goes down with it unheard
                while !devices.woken(&mut power, &mut touch, panel, SETTLE) {
                    run("sleep");
                    if devices.woken(&mut power, &mut touch, panel, UNASKED) {
                        break;
                    }
                }
                run("on");
                let shown = shown.lock().unwrap();
                self.0.lock().unwrap().wake(&shown);
            }
        }
    }
}

impl Screen {
    fn copy(&mut self, rows: &[u8], (x0, y0, x1, y1): Rect) {
        let (w, bytes) = (self.size.0, self.format.bytes());
        for y in y0..y1 {
            let at = (self.origin.1 + y) * self.stride + (self.origin.0 + x0) * bytes;
            self.memory[at..at + (x1 - x0) * bytes]
                .copy_from_slice(&rows[(y * w + x0) * bytes..(y * w + x1) * bytes]);
        }
    }

    fn put(&mut self, rows: &[u8], (x0, y0, x1, y1): Rect) -> Result<(), Box<dyn Error>> {
        let (w, h) = self.size;
        let ((x0, x1), (y0, y1)) = (thick(x0, x1, w), thick(y0, y1, h));
        let rect = (x0, y0, x1, y1);
        self.copy(rows, rect);
        // margins, and a header that stays, are not in the box of a page turn
        let page = (x1 - x0) * (y1 - y0) * 2 >= w * h;
        self.pages += u32::from(page);
        self.refresh(rect, page && self.pages.is_multiple_of(FLASH_EVERY), false)
    }

    /// `dither` is for a picture: the panel has 16 grays. Panels that can't do it leave it out.
    fn refresh(
        &self,
        (x0, y0, x1, y1): Rect,
        flash: bool,
        dither: bool,
    ) -> Result<(), Box<dyn Error>> {
        let config = sys::FBInkConfig {
            is_flashing: flash,
            dithering_mode: if dither {
                sys::HWD_ORDERED
            } else {
                sys::HWD_PASSTHROUGH
            },
            ..self.config
        };
        // around the box the framebuffer holds what the screen shows
        let (x0, x1) = stepped(x0, x1, self.size.0, self.step);
        let (y0, y1) = stepped(y0, y1, self.size.1, self.step);
        let [top, left] = [self.origin.1 + y0, self.origin.0 + x0].map(|v| v as u32);
        let [w, h] = [x1 - x0, y1 - y0].map(|v| v as u32);
        // SAFETY: a call on the open framebuffer; FBInk is only used under the screen's lock.
        match unsafe { sys::fbink_refresh(self.fd, top, left, w, h, &config) } {
            0 => Ok(()),
            e => Err(format!("fbink_refresh: {e}").into()),
        }
    }

    /// Shows `picture`. Without one, draws a moon in the corner: the page stays on the screen, and would
    /// look like a device that doesn't answer.
    fn sleep(&mut self, picture: Option<&Path>) {
        self.asleep = true;
        let (w, h) = self.size;
        if let Some(rows) = picture.and_then(|file| fitted(file, self.size, self.format)) {
            let page = (0, 0, w, h);
            self.copy(&rows, page);
            if let Err(e) = self.refresh(page, true, true) {
                eline!("BLITZ_TAURI_WINDOW: {e}");
            }
            return;
        }
        let side = (w / 14).next_multiple_of(8);
        let mut rows = vec![0; w * h * self.format.bytes()];
        let mark = (w - side, 0, w, side);
        for y in 0..side {
            let row: Vec<u8> = (0..side)
                .flat_map(|x| {
                    if in_moon(x, y, side) {
                        [0; 4]
                    } else {
                        [255; 4]
                    }
                })
                .collect();
            let bytes = self.format.bytes();
            let at = (y * w + mark.0) * bytes;
            convert(&row, &mut rows[at..at + side * bytes], self.format);
        }
        self.copy(&rows, mark);
        if let Err(e) = self.refresh(mark, false, false) {
            eline!("BLITZ_TAURI_WINDOW: {e}");
        }
    }

    fn wake(&mut self, shown: &[u8]) {
        self.asleep = false;
        if shown.is_empty() {
            return;
        }
        let page = (0, 0, self.size.0, self.size.1);
        self.copy(shown, page);
        if let Err(e) = self.refresh(page, true, false) {
            eline!("BLITZ_TAURI_WINDOW: {e}");
        }
    }
}

/// A page of `size` with the picture in `file` as large as fits, in the middle of white.
fn fitted(file: &Path, size: (usize, usize), format: PixelFormat) -> Option<Vec<u8>> {
    let (w, h) = (size.0 as u32, size.1 as u32);
    let picture = image::load_from_memory(&std::fs::read(file).ok()?).ok()?;
    let picture = picture
        .resize(w, h, imageops::FilterType::Triangle)
        .to_rgba8();
    let mut page = RgbaImage::from_pixel(w, h, Rgba([255; 4]));
    let (x, y) = ((w - picture.width()) / 2, (h - picture.height()) / 2);
    imageops::overlay(&mut page, &picture, x.into(), y.into());
    page.pixels_mut().for_each(|p| p.0.swap(0, 2)); // as the page is painted: blue first
    let mut rows = vec![0; size.0 * size.1 * format.bytes()];
    convert(&page, &mut rows, format);
    Some(rows)
}

/// Whether a pixel of a square is in the crescent drawn there: in one disc, and not in a second one up
/// and to the right of it.
fn in_moon(x: usize, y: usize, side: usize) -> bool {
    let at = |cx: f32, cy: f32| {
        let [x, y] = [x, y].map(|v| (v as f32 + 0.5) / side as f32);
        (x - cx).hypot(y - cy) < 0.32
    };
    at(0.5, 0.5) && !at(0.64, 0.38)
}

/// The devices under `/dev/input` that the app listens to, and whether each is the touch panel.
struct Devices(Vec<(RawFd, bool)>);

impl Devices {
    fn scan() -> Result<Self, Box<dyn Error>> {
        const WANTED: u32 = sys::INPUT_TOUCHSCREEN
            | sys::INPUT_POWER_BUTTON
            | sys::INPUT_SLEEP_COVER
            | sys::INPUT_PAGINATION_BUTTONS;
        let mut count = 0;
        // SAFETY: FBInk returns an array of `count` devices, ours to free. The matched ones are open.
        let devices = unsafe {
            let found = sys::fbink_input_scan(WANTED, 0, sys::NO_RECAP.into(), &mut count);
            if found.is_null() {
                return Err("FBInk finds no input devices".into());
            }
            let matched = std::slice::from_raw_parts(found, count)
                .iter()
                .filter(|d| d.matched)
                .map(|d| (d.fd, d.type_ & sys::INPUT_TOUCHSCREEN != 0))
                .collect::<Vec<_>>();
            libc::free(found.cast());
            matched
        };
        if !devices.iter().any(|(_, touches)| *touches) {
            return Err("FBInk finds no touch panel".into());
        }
        Ok(Self(devices))
    }

    /// The events that come next, each with whether the touch panel sent it; none when `wait` passes
    /// first. `None` once every device is gone.
    fn read(&mut self, wait: Duration) -> Option<Vec<(bool, Event)>> {
        let until = Instant::now() + wait;
        while !self.0.is_empty() {
            let mut polled: Vec<_> = self
                .0
                .iter()
                .map(|&(fd, _)| libc::pollfd {
                    fd,
                    events: libc::POLLIN,
                    revents: 0,
                })
                .collect();
            let left = until.saturating_duration_since(Instant::now());
            // up, or the last millisecond would spin
            let ms = left.as_micros().div_ceil(1000) as i32;
            // SAFETY: the array outlives the call.
            unsafe { libc::poll(polled.as_mut_ptr(), polled.len() as libc::nfds_t, ms) };
            let mut heard = Vec::new();
            let mut ready = polled.iter().map(|p| p.revents != 0);
            self.0.retain(|&(fd, touches)| {
                let mut buffer = [0; Event::SIZE * 64];
                if !ready.next().unwrap() {
                    return true;
                }
                // SAFETY: the buffer outlives the call.
                let n = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
                let read = &buffer[..n.max(0) as usize];
                let (events, _) = read.as_chunks();
                heard.extend(events.iter().map(|e| (touches, Event::read(e))));
                // a device unplugged reads as an error or as its end
                n > 0
                    || n < 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::EAGAIN)
            });
            if !heard.is_empty() || left.is_zero() {
                return Some(heard);
            }
        }
        None
    }

    /// Whether someone asks the sleeping device to wake within `wait`. Touches are none of that: the page
    /// doesn't hear of them, only their place is kept for the next one.
    fn woken(
        &mut self,
        power: &mut Power,
        touch: &mut Touch,
        panel: &Panel,
        wait: Duration,
    ) -> bool {
        let until = Instant::now() + wait;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let Some(heard) = self.read(left) else {
                return true;
            };
            let mut woken = false;
            for &(touches, e) in &heard {
                if let Some(turn) = power.event(e) {
                    woken = turn == Turn::Wake;
                } else if touches {
                    touch.event(e, panel, &|_| {});
                }
            }
            touch.leave_out();
            if woken || heard.is_empty() && left.is_zero() {
                return woken;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::io::Write;
    use std::os::fd::AsRawFd;
    use std::time::Duration;

    use super::super::evdev::{Event, Panel, Power, Touch};
    use super::{Devices, Input, PixelFormat, fitted, scale, stepped, thick};

    // The kernel doesn't send the next finger what it shares with one that touched the sleeping device.
    #[test]
    fn a_touch_while_asleep_is_kept_from_the_page_and_not_forgotten() {
        let panel = Panel {
            swap: false,
            mirror: (false, false),
            size: (1072, 1448),
            origin: (0, 0),
        };
        let (reader, mut writer) = std::io::pipe().unwrap();
        for (kind, code, value) in [(3u16, 57u16, 7i32), (3, 53, 500), (3, 54, 700), (0, 0, 0)] {
            writer.write_all(&[0; Event::SIZE - 8]).unwrap();
            writer.write_all(&kind.to_ne_bytes()).unwrap();
            writer.write_all(&code.to_ne_bytes()).unwrap();
            writer.write_all(&value.to_ne_bytes()).unwrap();
        }
        let (mut power, mut touch) = (Power::default(), Touch::default());
        power.idle();
        let mut devices = Devices(vec![(reader.as_raw_fd(), true)]);
        assert!(!devices.woken(&mut power, &mut touch, &panel, Duration::from_millis(1)));

        let seen = RefCell::new(Vec::new());
        for (kind, code, value) in [(3, 57, -1), (0, 0, 0), (3, 57, 8), (3, 54, 900), (0, 0, 0)] {
            let e = Event { kind, code, value };
            touch.event(e, &panel, &|i| seen.borrow_mut().push(i));
        }
        let (x, y) = (500., 900.);
        assert_eq!(seen.into_inner(), [Input::Pointer { x, y, down: true }]);
    }

    #[test]
    fn a_picture_fills_the_page_as_far_as_its_shape_allows() {
        let dir = std::env::temp_dir();
        let file = dir.join(format!("blitz-sleep-picture-{}", std::process::id()));
        let red = image::RgbaImage::from_pixel(2, 1, image::Rgba([255, 0, 0, 255]));
        red.save_with_format(&file, image::ImageFormat::Png)
            .unwrap();
        // twice as wide as high: white above and below it
        let gray = fitted(&file, (4, 4), PixelFormat::Gray8 { invert: false }).unwrap();
        assert_eq!(gray, [[255; 4], [76; 4], [76; 4], [255; 4]].concat());
        let color = fitted(&file, (4, 4), PixelFormat::Rgba).unwrap();
        assert_eq!(color[4 * 4..][..4], [255, 0, 0, 255]);

        std::fs::write(&file, "no picture").unwrap();
        assert_eq!(fitted(&file, (4, 4), PixelFormat::Rgba), None);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(fitted(&file, (4, 4), PixelFormat::Rgba), None);
    }

    #[test]
    fn a_line_is_refreshed_with_the_one_beside_it() {
        assert_eq!(thick(7, 9, 100), (7, 9));
        assert_eq!(thick(7, 8, 100), (7, 9));
        assert_eq!(thick(99, 100, 100), (98, 100));
    }

    #[test]
    fn a_mediatek_kobo_refreshes_more_than_what_changed() {
        assert_eq!(stepped(33, 47, 1448, 16), (32, 48));
        assert_eq!(stepped(32, 48, 1448, 16), (32, 48));
        assert_eq!(stepped(1441, 1447, 1448, 16), (1440, 1448));
        // the others refresh the box itself
        assert_eq!(stepped(33, 47, 1448, 1), (33, 47));
    }

    #[test]
    fn text_is_the_size_it_is_on_a_kindle() {
        // Clara and Libra; Aura H2O; Elipsa; Nia
        assert_eq!([300, 265, 227, 212].map(scale), [2.0, 1.75, 1.5, 1.5]);
    }
}
