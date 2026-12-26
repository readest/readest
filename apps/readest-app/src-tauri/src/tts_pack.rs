// Writes a Read Aloud chapter pack from the book's TTS cache without moving
// the audio through JS. On Android every byte JS sends to Rust crosses the
// IPC bridge as a JSON number (about 1 MB/s), so reading each sentence out of
// the cache database and writing it back as a pack took minutes for a long
// chapter. JS only needs each sentence's length to build the sidecar.
//
// Packs live in `<app cache>/tts-cache/<book hash>/packs/`, beside the book's
// `cache.db`. JS names files only by plain file name, never by path.

use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::fs::File;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_turso::DbInstances;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PackPart {
    /// A loose sentence: its audio BLOB in the cache database.
    Entry { key: String },
    /// A sentence already packed for another section: a range of that pack.
    Range {
        pack: String,
        offset: u64,
        length: u64,
    },
}

/// `name` if it is a single plain file name: no separator, `..` or root.
fn file_name(name: &str) -> Result<&str, String> {
    let mut components = Path::new(name).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(name),
        _ => Err(format!("not a plain file name: {name:?}")),
    }
}

/// Writes `parts` in order to `packs_dir/name` and returns each part's length.
async fn write_pack<F, Fut>(
    packs_dir: &Path,
    name: &str,
    parts: Vec<PackPart>,
    mut audio_of: F,
) -> Result<Vec<u64>, String>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Result<Vec<u8>, String>>,
{
    let target = packs_dir.join(file_name(name)?);
    let mut file = File::create(target).map_err(|e| e.to_string())?;
    let mut lengths = Vec::with_capacity(parts.len());
    for part in parts {
        let bytes = match part {
            PackPart::Entry { key } => audio_of(key).await?,
            PackPart::Range {
                pack,
                offset,
                length,
            } => {
                let mut source =
                    File::open(packs_dir.join(file_name(&pack)?)).map_err(|e| e.to_string())?;
                source
                    .seek(SeekFrom::Start(offset))
                    .map_err(|e| e.to_string())?;
                let mut bytes = Vec::new();
                source
                    .take(length)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if bytes.len() as u64 != length {
                    return Err(format!("{pack} is shorter than {offset}+{length}"));
                }
                bytes
            }
        };
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        lengths.push(bytes.len() as u64);
    }
    Ok(lengths)
}

#[tauri::command]
pub async fn tts_write_pack<R: Runtime>(
    app: AppHandle<R>,
    dbs: State<'_, DbInstances>,
    book_hash: String,
    name: String,
    parts: Vec<PackPart>,
) -> Result<Vec<u64>, String> {
    let book_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("tts-cache")
        .join(file_name(&book_hash)?);
    // The connection JS opened on this book's cache.db, whatever spelling of
    // the path it used.
    let db_file = book_dir
        .join("cache.db")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let conn = dbs
        .0
        .lock()
        .await
        .iter()
        .find(|(key, _)| {
            let path = Path::new(key.strip_prefix("sqlite:").unwrap_or(key));
            path.canonicalize().is_ok_and(|path| path == db_file)
        })
        .map(|(_, conn)| conn.clone())
        .ok_or("the book's TTS cache is not open")?;
    write_pack(&book_dir.join("packs"), &name, parts, |key| {
        let conn = conn.clone();
        async move {
            let rows = conn
                .select("SELECT audio FROM entries WHERE key = ?", vec![json!(key)])
                .await
                .map_err(|e| e.to_string())?;
            // The plugin returns a BLOB as an array of byte values.
            match rows.first().and_then(|row| row.get("audio")) {
                Some(JsonValue::Array(bytes)) => bytes
                    .iter()
                    .map(|byte| byte.as_u64().map(|byte| byte as u8))
                    .collect::<Option<Vec<u8>>>()
                    .ok_or_else(|| format!("bad audio for {key}")),
                _ => Err(format!("no audio for {key}")),
            }
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn packs_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tts-pack-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("packs")).expect("create packs dir");
        dir
    }

    fn audio(
        entries: &[(&str, &[u8])],
    ) -> impl FnMut(String) -> std::future::Ready<Result<Vec<u8>, String>> {
        let entries: HashMap<String, Vec<u8>> = entries
            .iter()
            .map(|(key, bytes)| (key.to_string(), bytes.to_vec()))
            .collect();
        move |key| {
            std::future::ready(
                entries
                    .get(&key)
                    .cloned()
                    .ok_or(format!("no audio for {key}")),
            )
        }
    }

    fn range(pack: &str, offset: u64, length: u64) -> PackPart {
        PackPart::Range {
            pack: pack.into(),
            offset,
            length,
        }
    }

    fn entry(key: &str) -> PackPart {
        PackPart::Entry { key: key.into() }
    }

    #[tokio::test]
    async fn writes_entries_and_pack_ranges_in_order() {
        let dir = packs_dir("concat");
        let packs = dir.join("packs");
        std::fs::write(packs.join("0-old.mp3"), [9, 8, 7, 6]).expect("write old pack");
        let parts = vec![entry("a"), range("0-old.mp3", 1, 2), entry("b"), entry("a")];
        let lengths = write_pack(
            &packs,
            "tmp-1-new.mp3",
            parts,
            audio(&[("a", &[1, 2, 3]), ("b", &[4, 5])]),
        )
        .await
        .expect("write pack");
        assert_eq!(lengths, vec![3, 2, 2, 3]);
        assert_eq!(
            std::fs::read(packs.join("tmp-1-new.mp3")).expect("read pack"),
            vec![1, 2, 3, 8, 7, 4, 5, 1, 2, 3]
        );
        std::fs::remove_dir_all(&dir).expect("clean up");
    }

    #[tokio::test]
    async fn names_cannot_leave_the_packs_folder() {
        let dir = packs_dir("confine");
        let packs = dir.join("packs");
        std::fs::write(dir.join("cache.db"), [1, 2, 3]).expect("write db stand-in");
        for name in ["../escape.mp3", "a/b.mp3", "/tmp/escape.mp3", "..", ".", ""] {
            assert!(
                write_pack(&packs, name, vec![], audio(&[])).await.is_err(),
                "wrote to {name:?}"
            );
            assert!(
                write_pack(&packs, "x.mp3", vec![range(name, 0, 1)], audio(&[]))
                    .await
                    .is_err(),
                "read from {name:?}"
            );
        }
        assert!(!dir.join("escape.mp3").exists());
        assert!(file_name("../hash").is_err() && file_name("0123abcd").is_ok());
        std::fs::remove_dir_all(&dir).expect("clean up");
    }

    #[tokio::test]
    async fn fails_on_a_missing_entry_or_a_short_range() {
        let dir = packs_dir("missing");
        let packs = dir.join("packs");
        std::fs::write(packs.join("0-old.mp3"), [1, 2]).expect("write old pack");
        for part in [
            entry("absent"),
            range("0-old.mp3", 1, 5),
            range("gone.mp3", 0, 1),
        ] {
            assert!(write_pack(&packs, "x.mp3", vec![part], audio(&[]))
                .await
                .is_err());
        }
        std::fs::remove_dir_all(&dir).expect("clean up");
    }
}
