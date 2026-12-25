// Shared helpers for the native import fast-path.
//
// Both the EPUB parser (`epub_parser`) and the MOBI/AZW/AZW3 parser
// (`mobi_parser`) need to:
//   - compute the same `partialMD5` over the input file as `utils/md5.ts`,
//     so the on-disk `Books/<hash>/...` layout stays stable regardless of
//     which parser produced the entry,
//   - clamp oversized cover artwork to the library-grid thumbnail size,
//     re-encoding as JPEG q85 when downscaling actually fires.
//
// Keeping these in a single module avoids drift between the two import
// paths (a divergent partialMD5 implementation would silently re-import
// every existing book under a new hash on the first run after a change).
//
// `RawCoverImage` is the IPC-shaped struct returned to JS as a byte array
// + MIME pair; the JS bridges (`tauriEpubBridge.ts`, `tauriMobiBridge.ts`)
// turn it back into a `Uint8Array` before persisting through the existing
// `Books/<hash>/cover.<ext>` path.

use image::{
    codecs::jpeg::JpegEncoder, imageops::FilterType, metadata::Orientation, DynamicImage,
    GenericImageView, ImageDecoder, ImageReader, ImageResult,
};
use md5::{Digest, Md5};
use serde::Serialize;
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::Path;
use zip::read::{ArchiveOffset, Config};
use zip::result::ZipResult;
use zip::ZipArchive;

/// Cover thumbnail target. Sized for the library grid (~250-300px @2x)
/// and the reader-sidebar / detail-view rows (which are smaller still).
/// Anything whose long edge is already at or below this stays untouched —
/// no decode/re-encode, original bytes are kept verbatim. Anything larger
/// is downscaled with [`COVER_RESIZE_FILTER`] and re-encoded as JPEG q85.
pub const COVER_MAX_LONG_EDGE: u32 = 512;
pub const COVER_JPEG_QUALITY: u8 = 85;

/// Resampling filter used to downscale covers. We deliberately use
/// `Triangle` (4-tap bilinear-ish) instead of `Lanczos3` (36-tap): at the
/// 512px-thumbnail scale the visual difference is imperceptible, but
/// Triangle is ~5-8x faster on a debug build (and ~3-5x faster on release)
/// because it touches far fewer source pixels per output pixel. Cover
/// thumbnails are displayed at <=300px in the UI, so any sharpening
/// advantage Lanczos3 would have is moot.
pub const COVER_RESIZE_FILTER: FilterType = FilterType::Triangle;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawCoverImage {
    /// Raw image bytes (serde will encode this as a JS array; the JS side
    /// converts it back to a Uint8Array before writing to disk).
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// Decode a cover and turn it the way its EXIF tag says, as a browser does. A
/// re-encoded cover has no tag, so without this a phone's photo ends up sideways.
pub fn decode_cover(bytes: &[u8]) -> ImageResult<DynamicImage> {
    let mut image = image::load_from_memory(bytes)?;
    let orientation = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()?
        .into_decoder()
        .and_then(|mut decoder| decoder.orientation())
        .unwrap_or(Orientation::NoTransforms);
    image.apply_orientation(orientation);
    Ok(image)
}

/// Decode `bytes`, and if the long edge exceeds [`COVER_MAX_LONG_EDGE`],
/// resize ([`COVER_RESIZE_FILTER`], aspect ratio preserved) and re-encode
/// as JPEG at [`COVER_JPEG_QUALITY`].
///
/// On any decode/encode failure we fall back to the original bytes + the
/// caller-provided MIME so a malformed (but viewable) cover still makes it
/// to disk. `hint_mime` is informative only — `decode_cover`
/// sniffs the actual format from the magic bytes, so misclaimed MIMEs in
/// the source container don't trip us up.
pub fn maybe_resize_cover(bytes: Vec<u8>, hint_mime: &str) -> (Vec<u8>, String) {
    let img = match decode_cover(&bytes) {
        Ok(i) => i,
        Err(_) => return (bytes, hint_mime.to_string()),
    };
    let (w, h) = img.dimensions();
    if w.max(h) <= COVER_MAX_LONG_EDGE {
        return (bytes, hint_mime.to_string());
    }
    let resized = img.resize(
        COVER_MAX_LONG_EDGE,
        COVER_MAX_LONG_EDGE,
        COVER_RESIZE_FILTER,
    );
    let rgb = resized.to_rgb8();

    let mut out = Vec::with_capacity(64 * 1024);
    {
        let mut encoder = JpegEncoder::new_with_quality(Cursor::new(&mut out), COVER_JPEG_QUALITY);
        if encoder
            .encode(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ExtendedColorType::Rgb8,
            )
            .is_err()
        {
            return (bytes, hint_mime.to_string());
        }
    }
    (out, "image/jpeg".to_string())
}

/// Open the archive of a book. Offset detection scans the entire file, so try
/// the recorded directory position first, keeping detection for ZIPs with
/// prepended data.
pub fn open_zip<R: Read + Seek + Clone>(file: R) -> ZipResult<ZipArchive<R>> {
    let config = Config {
        archive_offset: ArchiveOffset::Known(0),
    };
    ZipArchive::with_config(config, file.clone()).or_else(|_| ZipArchive::new(file))
}

/// Mirror of `utils/md5.ts::partialMD5`:
///
/// ```ts
///   step = 1024, size = 1024
///   for i in -1..=10:
///     start = min(file.size, step << (2*i))   // JS 32-bit shift
///     end   = min(start + size, file.size)
///     if start >= file.size: break
///     hash file[start..end]
/// ```
///
/// JS bit-shift operands are masked to their low 5 bits, so `1024 << -2`
/// actually means `1024 << 30`, which is far larger than any reasonable
/// file. That makes the very first iteration (`i = -1`) immediately break
/// for files smaller than ~1 `GiB`, leaving the hasher empty -> md5 of "" =
/// d41d8cd9... We must reproduce that behaviour bit-for-bit so existing
/// on-disk hashes (`Books/<hash>/...`) keep matching.
pub fn compute_partial_md5(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    compute_partial_md5_file(&mut file)
}

pub fn compute_partial_md5_file(file: &mut File) -> std::io::Result<String> {
    const STEP: u32 = 1024;
    const CHUNK: u64 = 1024;

    let file_len = file.metadata()?.len();

    let mut hasher = Md5::new();
    let mut buf = vec![0u8; CHUNK as usize];

    for i in -1i32..=10 {
        // JS evaluates `step << (2*i)` as a 32-bit shift, where the operand is
        // implicitly masked to its low 5 bits. So `1024 << -2` is the same as
        // `1024 << 30`, which overflows i32 to 0 (the high bits are dropped).
        // For i = 0..=4 the shift is 0..=8 and stays within i32; for i >= 5
        // the result overflows to 0 again. We mirror that with wrapping_shl.
        let shift_amount = ((2 * i) as u32) & 31;
        let shifted = (STEP as i32).wrapping_shl(shift_amount);
        // Negative i32 results coerce to 0 here. JS's Math.min would surface
        // the negative value, but the subsequent `start >= file.size` check
        // would skip the read; clamping to 0 gives the same observable
        // hash for non-empty files while avoiding negative seek offsets.
        let raw = shifted.max(0) as u64;
        let start = std::cmp::min(file_len, raw);
        if start >= file_len {
            break;
        }
        let end = std::cmp::min(start + CHUNK, file_len);
        let to_read = (end - start) as usize;
        file.seek(SeekFrom::Start(start))?;
        let slice = &mut buf[..to_read];
        file.read_exact(slice)?;
        hasher.update(&slice[..]);
    }

    Ok(format!("{:x}", hasher.finalize()))
}

/// A file that adds up the bytes read from it, its clones included.
#[cfg(test)]
#[derive(Clone)]
pub struct CountedFile<'a> {
    pub data: Cursor<&'a [u8]>,
    pub read: std::rc::Rc<std::cell::Cell<usize>>,
}

#[cfg(test)]
impl Read for CountedFile<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.data.read(buf)?;
        self.read.set(self.read.get() + n);
        Ok(n)
    }
}

#[cfg(test)]
impl Seek for CountedFile<'_> {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.data.seek(pos)
    }
}

/// A 1200x800 JPEG, red on the left and blue on the right, whose EXIF tag says
/// to turn it a quarter to the right: upright it is 800x1200 with red on top.
#[cfg(test)]
pub fn sideways_photo() -> Vec<u8> {
    const EXIF_ORIENTATION_6: &[u8] =
        b"\xff\xe1\x00\x22Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    let photo = image::RgbImage::from_fn(1200, 800, |x, _| {
        image::Rgb(if x < 600 {
            [220, 20, 20]
        } else {
            [20, 20, 220]
        })
    });
    let mut jpeg = Vec::new();
    JpegEncoder::new(&mut jpeg).encode_image(&photo).unwrap();
    jpeg.splice(2..2, EXIF_ORIENTATION_6.iter().copied());
    jpeg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resized_photo_cover_stays_upright() {
        let (cover, _) = maybe_resize_cover(sideways_photo(), "image/jpeg");
        let cover = image::load_from_memory(&cover).unwrap().into_rgb8();
        assert_eq!(cover.dimensions(), (341, 512));
        assert!(cover.get_pixel(170, 50)[0] > 150, "red is on top");
        assert!(cover.get_pixel(170, 460)[2] > 150, "blue is at the bottom");
    }
}
