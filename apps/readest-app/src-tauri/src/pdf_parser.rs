use crate::parser_common::compute_partial_md5_file;
use flate2::read::{DeflateDecoder, ZlibDecoder};
use memmap2::Mmap;
use pdf::{
    enc::StreamFilter,
    file::FileOptions,
    object::{ParseOptions, Resolve, Stream},
    primitive::{PdfStream, PdfString},
};
use serde::Serialize;
#[cfg(test)]
use std::path::Path;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};
use tauri::AppHandle;
#[cfg(target_os = "android")]
use tauri_plugin_fs::{FsExt, OpenOptions};
use tauri_plugin_native_bridge::{NativeBridgeExt, RenderPdfCoverRequest, RenderPdfCoverResponse};

const MAX_TRAILER_SEARCH_BYTES: u64 = 1024 * 1024;
const MAX_INFO_STRING_BYTES: usize = 64 * 1024;
const MAX_XMP_BYTES: usize = 1024 * 1024;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfInfo {
    pub title: Option<Vec<u8>>,
    pub author: Option<Vec<u8>>,
    pub subject: Option<Vec<u8>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedPdfMetadata {
    pub partial_md5: String,
    pub info: PdfInfo,
    pub xmp: Option<Vec<u8>>,
    /// `/Count` of the page tree root, for the import-time page count.
    pub page_count: u32,
}

#[tauri::command]
pub async fn parse_pdf_metadata<R: tauri::Runtime>(
    app: AppHandle<R>,
    file_path: String,
) -> Result<ParsedPdfMetadata, String> {
    ensure_path_allowed(&app, &file_path)?;
    let source = open_pdf_source(&app, &file_path)?;
    tauri::async_runtime::spawn_blocking(move || parse_pdf_metadata_file(source))
        .await
        .map_err(|e| format!("PDF parser task failed: {e}"))?
}

#[tauri::command]
pub async fn render_pdf_cover<R: tauri::Runtime>(
    app: AppHandle<R>,
    payload: RenderPdfCoverRequest,
) -> Result<RenderPdfCoverResponse, String> {
    ensure_path_allowed(&app, &payload.file_path)?;
    app.native_bridge()
        .render_pdf_cover(payload)
        .map_err(|e| e.to_string())
}

fn ensure_path_allowed<R: tauri::Runtime>(
    app: &AppHandle<R>,
    file_path: &str,
) -> Result<(), String> {
    #[cfg(feature = "webdriver")]
    let _ = (app, file_path);

    #[cfg(not(feature = "webdriver"))]
    {
        #[cfg(target_os = "android")]
        if file_path.starts_with("content://") {
            // ContentResolver enforces the picker/shared-intent URI grant when
            // the descriptor is opened. It is not a filesystem path, so it
            // cannot pass through fs_scope's Path-based validation.
            return Ok(());
        }
        crate::transfer_file::ensure_path_allowed(app, file_path).map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn open_pdf_source<R: tauri::Runtime>(app: &AppHandle<R>, file_path: &str) -> Result<File, String> {
    #[cfg(not(target_os = "android"))]
    let _ = app;

    #[cfg(target_os = "android")]
    if file_path.starts_with("content://") {
        let mut options = OpenOptions::new();
        options.read(true);
        let uri = tauri::Url::parse(file_path)
            .map_err(|e| format!("parse PDF content URI failed: {e}"))?;
        return app
            .fs()
            .open(uri, options)
            .map_err(|e| format!("open PDF content URI failed: {e}"));
    }

    File::open(file_path).map_err(|e| format!("open PDF failed: {e}"))
}

fn pdf_string_bytes(value: &Option<PdfString>) -> Option<Vec<u8>> {
    value
        .as_ref()
        .map(PdfString::as_bytes)
        .filter(|value| !value.is_empty() && value.len() <= MAX_INFO_STRING_BYTES)
        .map(ToOwned::to_owned)
}

fn read_bounded(reader: impl Read) -> Option<Vec<u8>> {
    let mut output = Vec::new();
    reader
        .take((MAX_XMP_BYTES + 1) as u64)
        .read_to_end(&mut output)
        .ok()?;
    (output.len() <= MAX_XMP_BYTES).then_some(output)
}

fn decode_xmp(raw: &[u8], filters: &[StreamFilter]) -> Option<Vec<u8>> {
    if raw.len() > MAX_XMP_BYTES {
        return None;
    }
    match filters {
        [] => Some(raw.to_vec()),
        [StreamFilter::FlateDecode(params)] if params.predictor == 1 => {
            read_bounded(ZlibDecoder::new(raw)).or_else(|| read_bounded(DeflateDecoder::new(raw)))
        }
        _ => None,
    }
}

fn decode_xmp_stream(raw_stream: PdfStream, resolver: &impl Resolve) -> Option<Vec<u8>> {
    let stream = Stream::<()>::from_stream(raw_stream.clone(), resolver).ok()?;
    if stream.len() > MAX_XMP_BYTES {
        return None;
    }
    let raw = raw_stream.raw_data(resolver).ok()?;
    decode_xmp(&raw, stream.get_filters())
}

fn validate_trailer(source: &mut (impl Read + Seek)) -> Result<(), String> {
    let file_len = source
        .seek(SeekFrom::End(0))
        .map_err(|e| format!("seek PDF trailer failed: {e}"))?;
    // Most PDFs have startxref near the end. Keep the wider
    // search for files with trailing data or a marker split across the cut.
    let mut trailer = Vec::new();
    for limit in [4096, MAX_TRAILER_SEARCH_BYTES] {
        let len = file_len.min(limit);
        if len == trailer.len() as u64 {
            break;
        }
        source
            .seek(SeekFrom::Start(file_len - len))
            .map_err(|e| format!("seek PDF trailer failed: {e}"))?;
        trailer.resize(len as usize, 0);
        source
            .read_exact(&mut trailer)
            .map_err(|e| format!("read PDF trailer failed: {e}"))?;
        if trailer
            .windows(b"startxref".len())
            .rev()
            .any(|w| w == b"startxref")
        {
            return Ok(());
        }
    }
    Err("parse PDF metadata failed: startxref is missing from the bounded trailer".into())
}

#[cfg(test)]
fn parse_pdf_metadata_sync(file_path: &str) -> Result<ParsedPdfMetadata, String> {
    let source = File::open(Path::new(file_path)).map_err(|e| format!("open PDF failed: {e}"))?;
    parse_pdf_metadata_file(source)
}

fn parse_pdf_metadata_file(mut source: File) -> Result<ParsedPdfMetadata, String> {
    validate_trailer(&mut source)?;

    // Mapping exposes random-access slices to the parser without copying the
    // complete file into a Vec. The OS pages in only the regions the trailer,
    // catalog, Info dictionary, and XMP stream actually touch.
    let mmap = unsafe { Mmap::map(&source) }.map_err(|e| format!("map PDF failed: {e}"))?;
    let document = FileOptions::uncached()
        .parse_options(ParseOptions::tolerant())
        .load(mmap)
        .map_err(|e| format!("parse PDF metadata failed: {e}"))?;

    let info = document
        .trailer
        .info_dict
        .as_ref()
        .map(|info| PdfInfo {
            title: pdf_string_bytes(&info.title),
            author: pdf_string_bytes(&info.author),
            subject: pdf_string_bytes(&info.subject),
        })
        .unwrap_or_default();

    let xmp = document.get_root().metadata.and_then(|metadata_ref| {
        let resolver = document.resolver();
        let raw_stream = resolver
            .resolve(metadata_ref.get_inner())
            .ok()?
            .into_stream(&resolver)
            .ok()?;
        decode_xmp_stream(raw_stream, &resolver)
    });
    let partial_md5 =
        compute_partial_md5_file(&mut source).map_err(|e| format!("partial_md5 failed: {e}"))?;

    Ok(ParsedPdfMetadata {
        partial_md5,
        info,
        xmp,
        page_count: document.num_pages(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::{
        fs::{remove_file, OpenOptions},
        io::{Cursor, Write},
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn extracts_info_and_xmp_without_loading_pdf_into_a_vec() {
        let fixture = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/__tests__/fixtures/data/sample-metadata.pdf"
        );
        let parsed = parse_pdf_metadata_sync(fixture).unwrap();

        assert_eq!(
            parsed.info.title.as_deref(),
            Some(b"PDF Metadata".as_slice())
        );
        assert_eq!(parsed.info.author.as_deref(), Some(b"Readest".as_slice()));
        assert!(parsed.xmp.as_deref().is_some_and(|xmp| xmp
            .windows(b"Metadata Series".len())
            .any(|w| w == b"Metadata Series")));
        assert!(!parsed.partial_md5.is_empty());
        assert!(parsed.page_count > 0);
    }

    #[test]
    fn bounds_decompressed_xmp() {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(b"small XMP").unwrap();
        let compressed = encoder.finish().unwrap();
        assert_eq!(
            decode_xmp(
                &compressed,
                &[StreamFilter::FlateDecode(Default::default())]
            )
            .as_deref(),
            Some(b"small XMP".as_slice())
        );

        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&vec![b'x'; MAX_XMP_BYTES + 1]).unwrap();
        let compressed = encoder.finish().unwrap();
        assert!(decode_xmp(
            &compressed,
            &[StreamFilter::FlateDecode(Default::default())]
        )
        .is_none());
    }

    #[test]
    fn rejects_oversized_raw_xmp_stream_before_decoding() {
        let stream = Stream::from_compressed((), vec![b'x'; MAX_XMP_BYTES + 1], Vec::new());
        let raw_stream = stream.to_pdf_stream(&mut pdf::object::NoUpdate).unwrap();
        assert!(decode_xmp_stream(raw_stream, &pdf::object::NoResolve).is_none());
    }

    struct CountingReader<R> {
        inner: R,
        bytes_read: usize,
    }

    impl<R: Read> Read for CountingReader<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let read = self.inner.read(buf)?;
            self.bytes_read += read;
            Ok(read)
        }
    }

    impl<R: Seek> Seek for CountingReader<R> {
        fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
            self.inner.seek(pos)
        }
    }

    #[test]
    fn reads_only_the_last_4_kib_when_startxref_is_near_the_end() {
        let fixture = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/__tests__/fixtures/data/sample-alice.pdf"
        );
        let mut source = CountingReader {
            inner: File::open(fixture).unwrap(),
            bytes_read: 0,
        };

        validate_trailer(&mut source).unwrap();

        assert_eq!(source.bytes_read, 4096);
    }

    #[test]
    fn finds_startxref_anywhere_in_the_last_1_mib() {
        let limit = MAX_TRAILER_SEARCH_BYTES as usize;
        // Bytes from the start of the marker to the end of the file.
        let validate = |distance: usize| {
            let mut pdf = vec![b' '; limit + 100];
            let start = pdf.len() - distance;
            pdf[start..start + 9].copy_from_slice(b"startxref");
            validate_trailer(&mut Cursor::new(pdf))
        };

        // 4097 to 4104 split the marker across the start of the first read.
        for distance in (4096..=4105).chain([9, 100_000, limit]) {
            assert!(validate(distance).is_ok(), "{distance} bytes from the end");
        }
        assert!(validate(limit + 1).is_err());
    }

    #[test]
    fn rejects_missing_startxref_after_bounded_tail_read() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "readest-pdf-missing-startxref-{}-{unique}.pdf",
            std::process::id()
        ));
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .read(true)
            .open(&path)
            .unwrap();
        file.write_all(b"%PDF-1.7\ninvalid trailer\n%%EOF").unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();

        let error = validate_trailer(&mut file).unwrap_err();
        remove_file(path).unwrap();

        assert!(error.contains("startxref is missing"));
    }
}
