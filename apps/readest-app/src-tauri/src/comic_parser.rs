// Native page measuring for comic archives (CBZ).
//
// A comic's double-page spread is usually stored as one wide image, and the
// reader gives each wide page a spread of its own. It has to know them all
// before laying out the book, since a spread moves every later page onto the
// other side. The webview's file layer fetches 128 KB to 1 MB for every small
// read, one call per page; here a single pass over the archive inflates only
// the header bytes of each image. The web fallback lives in utils/spread.ts.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek};

use imagesize::ImageError;

use crate::parser_common::open_zip;

// A page is read a step at a time until its size parses: a JPEG keeps the size
// behind its metadata segments, often tens of kilobytes in.
const HEAD_STEP: u64 = 16 * 1024;
const HEAD_LIMIT: u64 = 256 * 1024;

/// `[width, height]` in pixels of each image in the archive, by entry path.
/// Entries that are not images, or not readable, are left out.
#[tauri::command]
pub async fn get_comic_page_sizes(
    file_path: String,
) -> Result<HashMap<String, [usize; 2]>, String> {
    // Off the IPC dispatch thread, like the other parsers.
    tauri::async_runtime::spawn_blocking(move || {
        let file = File::open(&file_path).map_err(|e| format!("open failed: {e}"))?;
        page_sizes(&file).map_err(|e| format!("zip open failed: {e}"))
    })
    .await
    .map_err(|e| format!("join error: {e}"))?
}

fn page_sizes(
    file: impl Read + Seek + Clone,
) -> zip::result::ZipResult<HashMap<String, [usize; 2]>> {
    let mut zip = open_zip(file)?;
    let mut sizes = HashMap::new();
    let mut head = Vec::new();
    for i in 0..zip.len() {
        // Encrypted entries fail here; they stay unmeasured.
        let Ok(entry) = zip.by_index(i) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let Ok(name) = entry.name().map(|name| name.into_owned()) else {
            continue;
        };
        let probe = match name.rsplit_once('.') {
            _ if entry.size() <= HEAD_STEP => 0,
            Some((_, ext)) if ext.eq_ignore_ascii_case("png") => 24,
            Some((_, ext))
                if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") =>
            {
                512
            }
            _ => 0,
        };
        if let Some(size) = read_image_size(entry, probe, &mut head) {
            sizes.insert(name, size);
        }
    }
    Ok(sizes)
}

fn read_image_size(reader: impl Read, probe: u64, head: &mut Vec<u8>) -> Option<[usize; 2]> {
    let mut reader = reader.take(HEAD_LIMIT);
    head.clear();
    // PNG dimensions end at byte 24. A JPEG with little metadata also fits
    // in a short probe. Keep the bytes for larger headers and mislabeled files.
    if probe > 0 {
        reader.by_ref().take(probe).read_to_end(head).ok()?;
        if head.starts_with(b"\x89PNG\r\n\x1a\n") || head.starts_with(b"\xff\xd8\xff") {
            if let Ok(size) = imagesize::blob_size(head) {
                return Some([size.width, size.height]);
            }
        }
    }
    loop {
        let step = HEAD_STEP - head.len() as u64 % HEAD_STEP;
        let read = reader.by_ref().take(step).read_to_end(head).ok()?;
        match imagesize::blob_size(head) {
            Ok(size) => return Some([size.width, size.height]),
            // The header runs past what has been read: read on, if there is more.
            Err(ImageError::IoError(_)) if read > 0 => continue,
            Err(_) => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser_common::CountedFile;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut data = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        data.extend(width.to_be_bytes());
        data.extend(height.to_be_bytes());
        data.extend([8, 6, 0, 0, 0]);
        data
    }

    // A JPEG whose size marker sits behind `app_len` bytes of metadata.
    fn jpeg(width: u16, height: u16, app_len: u16) -> Vec<u8> {
        let mut data = vec![0xff, 0xd8, 0xff, 0xe1];
        data.extend(app_len.to_be_bytes());
        let mut x: u32 = 1;
        data.extend((2..app_len).map(|_| {
            x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (x >> 24) as u8
        }));
        data.extend([0xff, 0xc0, 0x00, 0x11, 0x08]);
        data.extend(height.to_be_bytes());
        data.extend(width.to_be_bytes());
        data
    }

    fn archive(entries: &[(&str, Vec<u8>, CompressionMethod)]) -> Cursor<Vec<u8>> {
        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(Cursor::new(&mut buf));
            for (name, data, method) in entries {
                w.start_file(
                    *name,
                    SimpleFileOptions::default().compression_method(*method),
                )
                .unwrap();
                w.write_all(data).unwrap();
            }
            w.finish().unwrap();
        }
        Cursor::new(buf)
    }

    #[test]
    fn measures_without_reading_the_whole_comic() {
        // By this file's place, not the crate's: Readest Lite builds it too.
        let data = include_bytes!("../../src/__tests__/fixtures/data/sample-metadata.cbz").to_vec();
        let file = CountedFile {
            data: Cursor::new(&data),
            read: Default::default(),
        };
        let sizes = page_sizes(file.clone()).unwrap();
        assert_eq!(sizes.len(), 7);
        assert_eq!(sizes["0000_cover.jpeg"], [1448, 2200]);
        assert!(file.read.get() < data.len());

        let prefixed = [b"prefix".as_slice(), &data].concat();
        assert_eq!(page_sizes(Cursor::new(prefixed)).unwrap(), sizes);
    }

    #[test]
    fn measures_short_headers_without_reading_a_full_step() {
        for (name, mut page) in [
            ("01.PNG", png(1200, 1829)),
            ("02.JPG", jpeg(1200, 1829, 150)),
        ] {
            page.resize(4 * HEAD_STEP as usize, 0);
            let zip = archive(&[(name, page, CompressionMethod::Stored)]);
            let file = CountedFile {
                data: Cursor::new(zip.get_ref()),
                read: Default::default(),
            };
            let sizes = page_sizes(file.clone()).unwrap();
            assert_eq!(sizes[name], [1200, 1829]);
            let read = file.read.get() as u64;
            assert!(read < HEAD_STEP, "read {read} bytes to measure {name}");
        }
    }

    #[test]
    fn measures_each_image_from_its_header() {
        let zip = archive(&[
            ("01.png", png(1200, 1829), CompressionMethod::Stored),
            // Size marker past the first read step.
            (
                "02.jpg",
                jpeg(2200, 1673, 40_000),
                CompressionMethod::Deflated,
            ),
            // A JPEG named as a PNG.
            (
                "03.png",
                jpeg(1500, 2100, 40_000),
                CompressionMethod::Deflated,
            ),
            (
                "ComicInfo.xml",
                b"<ComicInfo/>".to_vec(),
                CompressionMethod::Deflated,
            ),
        ]);
        let sizes = page_sizes(zip).unwrap();
        assert_eq!(sizes.len(), 3);
        assert_eq!(sizes["01.png"], [1200, 1829]);
        assert_eq!(sizes["02.jpg"], [2200, 1673]);
        assert_eq!(sizes["03.png"], [1500, 2100]);
    }

    #[test]
    fn leaves_out_an_image_cut_short_before_its_size() {
        let mut data = jpeg(2200, 1673, 40_000);
        data.truncate(30_000);
        let zip = archive(&[("01.jpg", data, CompressionMethod::Deflated)]);
        assert!(page_sizes(zip).unwrap().is_empty());
    }
}
