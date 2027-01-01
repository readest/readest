//! `BLITZ_TAURI_WINDOW` (cargo feature `window`): shows each painted frame on a screen and takes its
//! input. This file has what any screen needs: the input the page gets, what a frame changed, and its
//! pixels in the screen's own format. A screen of its own kind goes in a file under `display/`: it opens
//! itself, passes its input to `on_input` from a thread, and puts a box of pixels. There are three: an
//! X11 window (`x11.rs`), a window of AppLoad on a reMarkable (`qtfb.rs`), and a Kobo's whole screen
//! (`fbink.rs`, cargo feature `fbink`).
use std::sync::{Arc, Mutex};

#[cfg(all(target_os = "linux", any(feature = "fbink", test)))]
mod evdev;
#[cfg(feature = "fbink")]
mod fbink;
#[cfg(target_os = "linux")]
mod qtfb;
mod x11;

#[cfg(feature = "fbink")]
use fbink::Fbink;
#[cfg(target_os = "linux")]
use qtfb::Qtfb;
use x11::X11;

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

enum Screen {
    X11(X11),
    #[cfg(target_os = "linux")]
    Qtfb(Qtfb),
    #[cfg(feature = "fbink")]
    Fbink(Fbink),
}

pub(crate) struct Display {
    screen: Screen,
    size: (usize, usize),
    /// The screen's own scale, when it isn't a window the size of `BLITZ_TAURI_SIZE`.
    pub scale: Option<f32>,
    format: PixelFormat,
    /// The last frame as sent (rows of the screen's pixels), for the screen to show again.
    last: Arc<Mutex<Vec<u8>>>,
    /// The cairo frame `last` was made from (BGRX rows), to find what the next one changes.
    prev: Mutex<Vec<u8>>,
}

impl Display {
    /// `None` when the variable is unset or the screen can't be opened.
    pub fn from_env(
        w: u32,
        h: u32,
        title: &str,
        on_input: impl Fn(Input) + Send + 'static,
    ) -> Option<Self> {
        let mode = std::env::var("BLITZ_TAURI_WINDOW")
            .ok()
            .filter(|v| !v.is_empty() && v != "0")?;
        let last = Arc::<Mutex<Vec<u8>>>::default();
        let (w16, h16) = (w as u16, h as u16);
        let mut size = (w as usize, h as usize);
        #[cfg_attr(not(feature = "fbink"), expect(unused_mut))]
        let mut scale = None;
        let opened = match mode.as_str() {
            #[cfg(target_os = "linux")]
            "qtfb" => Qtfb::open(w16, h16, on_input).map(|q| (Screen::Qtfb(q), PixelFormat::Rgba)),
            #[cfg(feature = "fbink")]
            "fbink" => Fbink::open(last.clone(), on_input).map(|o| {
                (size, scale) = (o.size, Some(o.scale));
                (Screen::Fbink(o.screen), o.format)
            }),
            _ => X11::open(w16, h16, title, mode == "gray", last.clone(), on_input).map(
                |(x, format)| {
                    size = (x.size.0.into(), x.size.1.into());
                    (Screen::X11(x), format)
                },
            ),
        };
        match opened {
            Ok((screen, format)) => Some(Self {
                screen,
                size,
                scale,
                format,
                last,
                prev: Mutex::default(),
            }),
            Err(e) => {
                log::error!("BLITZ_TAURI_WINDOW: no window: {e}");
                None
            }
        }
    }

    pub fn size(&self) -> (u32, u32) {
        (self.size.0 as u32, self.size.1 as u32)
    }

    /// Shows a cairo RGB24 frame (`stride` bytes per row; BGRX on little-endian) that differs
    /// from the last only `within` a box, sending only the box that changed (each update is a
    /// refresh on e-ink). Returns that box, `None` when nothing changed.
    pub fn present(&self, data: &[u8], stride: usize, within: Rect) -> Option<Rect> {
        let mut shown = self.last.lock().unwrap();
        let mut prev = self.prev.lock().unwrap();
        let rect = update(
            &mut prev,
            &mut shown,
            data,
            stride,
            self.size,
            within,
            self.format,
        );
        if let Some(rect) = rect {
            let sent = match &self.screen {
                Screen::X11(x) => x.put(&shown, rect),
                #[cfg(target_os = "linux")]
                Screen::Qtfb(q) => q.put(&shown, rect),
                #[cfg(feature = "fbink")]
                Screen::Fbink(f) => f.put(&shown, rect),
            };
            if let Err(e) = sent {
                log::error!("BLITZ_TAURI_WINDOW: {e}");
            }
        }
        rect
    }
}

/// How the window's pixels are laid out.
#[derive(Clone, Copy)]
enum PixelFormat {
    /// 32 bits per pixel, BGRX; `gray` shows the frame as an e-ink screen would.
    Bgrx { gray: bool },
    /// 32 bits per pixel, RGBA with every pixel opaque (AppLoad).
    #[cfg(target_os = "linux")]
    Rgba,
    /// The same, blue first.
    #[cfg(feature = "fbink")]
    Bgra,
    /// 8 bits per pixel on a StaticGray visual (Kindle's X server); `invert` when white is 0.
    Gray8 { invert: bool },
}

impl PixelFormat {
    fn bytes(self) -> usize {
        match self {
            PixelFormat::Gray8 { .. } => 1,
            _ => 4,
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
        #[cfg(target_os = "linux")]
        PixelFormat::Rgba => {
            for (p, d) in src.iter().zip(dst.as_chunks_mut::<4>().0) {
                *d = [p[2], p[1], p[0], 255];
            }
        }
        #[cfg(feature = "fbink")]
        PixelFormat::Bgra => {
            for (p, d) in src.iter().zip(dst.as_chunks_mut::<4>().0) {
                *d = [p[0], p[1], p[2], 255];
            }
        }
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

/// A box of pixels: left, top, right, bottom (right and bottom exclusive).
pub(crate) type Rect = (usize, usize, usize, usize);

#[cfg(test)]
mod tests {
    use super::{PixelFormat, convert, update};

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

    // AppLoad's window takes red first and an alpha: BGRX there swapped red and blue, on a clear page.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_appload_window_gets_opaque_rgba() {
        let mut row = [0u8; 8];
        convert(&[1, 2, 3, 0, 255, 255, 255, 0], &mut row, PixelFormat::Rgba);
        assert_eq!(row, [3, 2, 1, 255, 255, 255, 255, 255]);
    }
}
