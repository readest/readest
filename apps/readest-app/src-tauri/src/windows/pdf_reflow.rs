use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_RESULT_BYTES: u64 = 40 * 1024 * 1024;
const MISSING_CONVERTER: &str = "The local MinerU converter is missing.";
const READ_FAILED: &str = "Could not read this PDF page.";

static READER: Mutex<Option<PageReader>> = Mutex::new(None);

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PageBlock {
    Text { text: String },
    Heading { text: String },
    Footnote { text: String },
    Picture { src: String, caption: String },
}

struct PageReader {
    process: Child,
    input: ChildStdin,
    replies: mpsc::Receiver<Vec<u8>>,
    _script_dir: tempfile::TempDir,
}

impl PageReader {
    fn start(runtime: &Path, device: &str) -> io::Result<Self> {
        // OCR's Windows render workers need an importable entry script.
        let script_dir = tempfile::tempdir()?;
        let script = script_dir.path().join("pdf_reflow.py");
        fs::write(&script, include_str!("pdf_reflow.py"))?;
        let mut process = Command::new(runtime.join("venv/Scripts/python.exe"))
            .creation_flags(CREATE_NO_WINDOW)
            .current_dir(script_dir.path())
            .env("MINERU_HOME", runtime.join("mineru-home"))
            .env("HF_HOME", runtime.join("hf-cache"))
            .env("HF_HUB_OFFLINE", "1")
            .env("MINERU_MODEL_SOURCE", "local")
            .env("MINERU_TELEMETRY_DISABLED", "1")
            .env("MINERU_MODEL_ONNX_DEVICE", device)
            .env("MINERU_MODEL_SMALL_BACKEND", "onnx")
            .env_remove("MINERU_MODEL_ROOT")
            .args(["-I", "-X", "utf8"])
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let input = process.stdin.take().expect("stdin is piped");
        let output = process.stdout.take().expect("stdout is piped");
        let (send, replies) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut output = BufReader::new(output);
            loop {
                let mut line = Vec::new();
                let read = output
                    .by_ref()
                    .take(MAX_RESULT_BYTES)
                    .read_until(b'\n', &mut line);
                if read.is_err() || line.last() != Some(&b'\n') || send.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            process,
            input,
            replies,
            _script_dir: script_dir,
        })
    }

    fn read(&mut self, source: &Path, page: u32) -> Result<Vec<PageBlock>, ()> {
        serde_json::to_writer(&mut self.input, &(source, page)).map_err(|_| ())?;
        self.input.write_all(b"\n").map_err(|_| ())?;
        self.input.flush().map_err(|_| ())?;
        let line = self
            .replies
            .recv_timeout(Duration::from_secs(45))
            .map_err(|_| ())?;
        serde_json::from_slice(&line).map_err(|_| ())
    }
}

impl Drop for PageReader {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn cache_path(root: &Path, source: &Path, metadata: &fs::Metadata, page: u32) -> Option<PathBuf> {
    let mut hash = DefaultHasher::new();
    source.hash(&mut hash);
    metadata.len().hash(&mut hash);
    metadata.modified().ok()?.hash(&mut hash);
    Some(root.join(format!("{:016x}-{page}.json", hash.finish())))
}

fn save_page(path: &Path, blocks: &[PageBlock]) -> io::Result<()> {
    let root = path.parent().expect("cache file has a parent");
    fs::create_dir_all(root)?;
    let mut output = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(output.as_file_mut(), blocks)?;
    output.persist(path)?;
    Ok(())
}

#[tauri::command]
pub async fn read_pdf_reflow_page<R: Runtime>(
    app: AppHandle<R>,
    file_path: String,
    page_number: u32,
) -> Result<Vec<PageBlock>, String> {
    if page_number == 0 {
        return Err(READ_FAILED.to_string());
    }
    let local_data = app.path().app_local_data_dir().ok();
    let cache_dir = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|root| root.join("pdf-reflow-v1"));
    tauri::async_runtime::spawn_blocking(move || {
        let source = crate::transfer_file::ensure_path_allowed(&app, &file_path)
            .map_err(|_| READ_FAILED.to_string())?;
        let metadata = fs::metadata(&source).map_err(|_| READ_FAILED.to_string())?;
        if !metadata.is_file()
            || !source
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        {
            return Err(READ_FAILED.to_string());
        }

        let cache_file =
            cache_dir.and_then(|root| cache_path(&root, &source, &metadata, page_number));
        let load_cache = || {
            let path = cache_file.as_ref()?;
            if fs::metadata(path).ok()?.len() > MAX_RESULT_BYTES {
                return None;
            }
            serde_json::from_slice(&fs::read(path).ok()?).ok()
        };
        if let Some(cached) = load_cache() {
            return Ok(cached);
        }

        let beside_exe = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(PathBuf::from));
        let runtime = beside_exe
            .into_iter()
            .chain(local_data)
            .map(|dir| dir.join("mineru"))
            .find(|dir| {
                dir.join("venv/Scripts/python.exe").is_file()
                    && dir.join("mineru-home/models/MinerU-4_models_onnx").is_dir()
            })
            .ok_or_else(|| MISSING_CONVERTER.to_string())?;

        let mut reader = READER.lock().map_err(|_| READ_FAILED.to_string())?;
        // A second reader window may have filled the cache while we waited.
        if let Some(cached) = load_cache() {
            return Ok(cached);
        }
        if reader.is_none() {
            *reader = Some(
                PageReader::start(&runtime, "gpu").map_err(|_| MISSING_CONVERTER.to_string())?,
            );
        }
        let blocks = match reader
            .as_mut()
            .expect("reader is started")
            .read(&source, page_number)
        {
            Ok(result) => result,
            Err(()) => {
                *reader = None;
                let mut fallback =
                    PageReader::start(&runtime, "cpu").map_err(|_| READ_FAILED.to_string())?;
                let result = fallback
                    .read(&source, page_number)
                    .map_err(|_| READ_FAILED.to_string())?;
                *reader = Some(fallback);
                result
            }
        };
        if let Some(path) = cache_file {
            let _ = save_page(&path, &blocks);
        }
        Ok(blocks)
    })
    .await
    .map_err(|_| READ_FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rereading_a_page_reuses_the_cache_until_the_pdf_changes() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("book.pdf");
        let root = temp.path().join("cache");
        fs::write(&source, b"first PDF revision").unwrap();
        let metadata = fs::metadata(&source).unwrap();
        let first = cache_path(&root, &source, &metadata, 2).unwrap();
        let blocks = [PageBlock::Text {
            text: "正文".to_string(),
        }];
        save_page(&first, &blocks).unwrap();

        assert_eq!(cache_path(&root, &source, &metadata, 2).unwrap(), first);
        assert_ne!(cache_path(&root, &source, &metadata, 3).unwrap(), first);
        let loaded: Vec<PageBlock> = serde_json::from_slice(&fs::read(&first).unwrap()).unwrap();
        assert!(matches!(&loaded[0], PageBlock::Text { text } if text == "正文"));

        fs::write(&source, b"revised").unwrap();
        let revised = fs::metadata(&source).unwrap();
        assert_ne!(cache_path(&root, &source, &revised, 2).unwrap(), first);
    }
}
