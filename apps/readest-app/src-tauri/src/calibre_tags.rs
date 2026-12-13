use rusqlite::{
    functions::FunctionFlags, params, Connection, OpenFlags, OptionalExtension, Transaction,
    TransactionBehavior,
};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::Duration;

type Fields = BTreeMap<String, Option<String>>;

#[derive(Debug, serde::Deserialize)]
pub struct MetadataPatch {
    expected: Fields,
    desired: Fields,
    #[serde(default)]
    preserve_tags: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum TagWrite {
    Applied { tags: Vec<String>, metadata: Fields },
    Conflict { tags: Vec<String>, metadata: Fields },
    RestageEpub { tags: Vec<String> },
}

#[derive(Debug, serde::Deserialize)]
pub struct EpubPatch {
    book_path: String,
    staged_path: String,
    expected_md5: String,
    subject: Option<Vec<String>>,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri command surface mirrors the JS caller's options.
pub async fn write_calibre_tags<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    catalog_path: String,
    expected_library_id: String,
    uuid: String,
    expected_tags: Vec<String>,
    tags: Vec<String>,
    metadata: Option<MetadataPatch>,
    epub: Option<EpubPatch>,
) -> Result<TagWrite, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::calibre_access::with_authorized_catalog(&app, &catalog_path, |catalog| {
            let epub = epub
                .map(|patch| {
                    let resolve = |value: &str| {
                        crate::transfer_file::ensure_path_allowed(&app, value)
                            .map_err(|e| e.to_string())
                    };
                    Ok::<_, String>((
                        resolve(&patch.book_path)?,
                        resolve(&patch.staged_path)?,
                        patch.expected_md5,
                        patch.subject,
                    ))
                })
                .transpose()?;
            edit_tags(
                catalog,
                &expected_library_id,
                &uuid,
                expected_tags,
                tags,
                metadata,
                epub,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn normalise(tags: Vec<String>) -> BTreeMap<String, String> {
    let mut names = BTreeMap::new();
    for tag in tags {
        let name = tag
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .replace(',', ";");
        if !name.is_empty() {
            names.entry(name.to_lowercase()).or_insert(name);
        }
    }
    names
}

fn read_field(tx: &Transaction<'_>, id: i64, field: &str) -> rusqlite::Result<Option<String>> {
    let sql = match field {
        "publisher" => "SELECT p.name FROM publishers p JOIN books_publishers_link l ON l.publisher=p.id WHERE l.book=?1",
        "description" => "SELECT text FROM comments WHERE book=?1",
        "isbn" => "SELECT val FROM identifiers WHERE book=?1 AND type='isbn'",
        "published" => "SELECT CASE WHEN substr(pubdate,1,4) > '0101' THEN substr(pubdate,1,10) END FROM books WHERE id=?1",
        "series" => "SELECT s.name FROM series s JOIN books_series_link l ON l.series=s.id WHERE l.book=?1",
        "seriesIndex" => "SELECT b.series_index FROM books b JOIN books_series_link l ON l.book=b.id WHERE b.id=?1",
        "language" => "SELECT l.lang_code FROM languages l JOIN books_languages_link bl ON bl.lang_code=l.id WHERE bl.book=?1 ORDER BY bl.item_order, bl.id LIMIT 1",
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    if field == "seriesIndex" {
        return tx
            .query_row(sql, [id], |r| {
                r.get::<_, f64>(0).map(|value| value.to_string())
            })
            .optional();
    }
    tx.query_row(sql, [id], |r| r.get::<_, Option<String>>(0))
        .optional()
        .map(Option::flatten)
}

fn write_field(
    tx: &Transaction<'_>,
    id: i64,
    field: &str,
    value: &Option<String>,
) -> rusqlite::Result<()> {
    match (field, value) {
        ("publisher", Some(name)) => {
            tx.execute(
                "INSERT OR IGNORE INTO publishers(name, sort) VALUES (?1, ?1)",
                [name],
            )?;
            tx.execute("INSERT INTO books_publishers_link(book, publisher) VALUES(?1, (SELECT id FROM publishers WHERE name=?2)) ON CONFLICT(book) DO UPDATE SET publisher=excluded.publisher", params![id, name])?;
        }
        ("publisher", None) => {
            tx.execute("DELETE FROM books_publishers_link WHERE book=?1", [id])?;
        }
        ("description", Some(text)) => {
            tx.execute("INSERT INTO comments(book, text) VALUES(?1, ?2) ON CONFLICT(book) DO UPDATE SET text=excluded.text", params![id, text])?;
        }
        ("description", None) => {
            tx.execute("DELETE FROM comments WHERE book=?1", [id])?;
        }
        ("isbn", Some(val)) => {
            tx.execute("INSERT INTO identifiers(book, type, val) VALUES(?1, 'isbn', ?2) ON CONFLICT(book,type) DO UPDATE SET val=excluded.val", params![id, val])?;
        }
        ("isbn", None) => {
            tx.execute(
                "DELETE FROM identifiers WHERE book=?1 AND type='isbn'",
                [id],
            )?;
        }
        ("published", date) => {
            let date = date.as_deref().unwrap_or("0101-01-01");
            let mut fields = date.split('-');
            let year = fields
                .next()
                .filter(|v| v.len() == 4)
                .and_then(|v| v.parse::<u32>().ok());
            let two = |v: Option<&str>| {
                v.filter(|v| v.len() == 2)
                    .and_then(|v| v.parse::<u32>().ok())
            };
            let (Some(year), Some(month), Some(day), None) =
                (year, two(fields.next()), two(fields.next()), fields.next())
            else {
                return Err(rusqlite::Error::InvalidQuery);
            };
            let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
            let max = match month {
                2 if leap => 29,
                2 => 28,
                4 | 6 | 9 | 11 => 30,
                1..=12 => 31,
                _ => 0,
            };
            if year == 0 || day == 0 || day > max {
                return Err(rusqlite::Error::InvalidQuery);
            }
            tx.execute(
                "UPDATE books SET pubdate=?2 WHERE id=?1",
                params![id, format!("{date} 00:00:00+00:00")],
            )?;
        }
        ("series", Some(name)) => {
            if name.trim().is_empty() {
                return Err(rusqlite::Error::InvalidQuery);
            }
            tx.execute("INSERT OR IGNORE INTO series(name) VALUES (?1)", [name])?;
            tx.execute("INSERT INTO books_series_link(book, series) VALUES (?1,(SELECT id FROM series WHERE name=?2)) ON CONFLICT(book) DO UPDATE SET series=excluded.series", params![id, name])?;
        }
        ("series", None) => {
            tx.execute("DELETE FROM books_series_link WHERE book=?1", [id])?;
            tx.execute("UPDATE books SET series_index=1 WHERE id=?1", [id])?;
        }
        ("seriesIndex", index) => {
            let index = index
                .as_deref()
                .unwrap_or("1")
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or(rusqlite::Error::InvalidQuery)?;
            tx.execute(
                "UPDATE books SET series_index=?2 WHERE id=?1",
                params![id, index],
            )?;
        }
        // The form edits the primary language only, matching the EPUB writer.
        ("language", code) => {
            let previous: Option<i64> = tx.query_row(
                "SELECT id FROM books_languages_link WHERE book=?1 ORDER BY item_order, id LIMIT 1",
                [id], |r| r.get(0),
            ).optional()?;
            if let Some(previous) = previous {
                tx.execute("DELETE FROM books_languages_link WHERE id=?1", [previous])?;
            }
            if let Some(code) = code {
                if code.len() != 3 || !code.bytes().all(|c| c.is_ascii_lowercase()) {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                tx.execute(
                    "INSERT OR IGNORE INTO languages(lang_code) VALUES (?1)",
                    [code],
                )?;
                tx.execute(
                    "INSERT INTO books_languages_link(book, lang_code, item_order)
                    VALUES (?1,(SELECT id FROM languages WHERE lang_code=?2),-1)
                    ON CONFLICT(book,lang_code) DO UPDATE SET item_order=-1",
                    params![id, code],
                )?;
            }
        }
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    Ok(())
}

fn edit_tags(
    path: &Path,
    expected_library_id: &str,
    uuid: &str,
    expected_tags: Vec<String>,
    tags: Vec<String>,
    metadata: Option<MetadataPatch>,
    epub: Option<(
        std::path::PathBuf,
        std::path::PathBuf,
        String,
        Option<Vec<String>>,
    )>,
) -> Result<TagWrite, String> {
    let busy_error = "Calibre is using this catalog. Close Calibre or pause sync and try again.";
    for suffix in ["metadata.db-wal", "metadata.db-journal"] {
        if path.with_file_name(suffix).exists() {
            return Err(busy_error.into());
        }
    }
    // Surface Android's actual filesystem permission error before SQLite can
    // replace it with a generic failure-to-open message. Never create a catalog.
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| error.to_string())?;
    db.busy_timeout(Duration::ZERO)
        .map_err(|error| error.to_string())?;

    // Calibre's books_update_trg references title_sort even when the title does
    // not change. Register a fail-closed function: this editor must never sort
    // or change titles.
    db.create_scalar_function(
        "title_sort",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_INNOCUOUS,
        {
            // The series insert trigger also calls title_sort. Restrict its
            // result to the explicitly selected new series; book titles and
            // existing series are never re-sorted by this bridge.
            let series = metadata
                .as_ref()
                .and_then(|patch| patch.desired.get("series"))
                .cloned()
                .flatten();
            move |ctx| -> rusqlite::Result<String> {
                let name = ctx.get::<String>(0)?;
                if series.as_deref() != Some(&name) {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                Ok(name)
            }
        },
    )
    .map_err(|error| error.to_string())?;
    db.pragma_update(None, "trusted_schema", false)
        .map_err(|error| error.to_string())?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| busy_error.to_string())?;
    let mode: String = tx
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if mode != "delete" {
        return Err("Close Calibre and use a local catalog in SQLite DELETE journal mode".into());
    }

    let library_id: String = tx
        .query_row(
            "SELECT min(uuid) FROM library_id HAVING count(*) = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if library_id != expected_library_id {
        return Err("The Calibre library at this path has changed; nothing was written".into());
    }
    let book_id: i64 = tx
        .query_row(
            "SELECT min(id) FROM books WHERE lower(uuid) = lower(?1) HAVING count(*) = 1",
            [uuid],
            |row| row.get(0),
        )
        .map_err(|_| "The linked book UUID is not unique in this Calibre catalog".to_string())?;
    let mut desired = normalise(tags);
    let resolve = || -> rusqlite::Result<Vec<String>> {
        let mut linked = tx.prepare(
            "SELECT t.name FROM tags t JOIN books_tags_link l ON l.tag = t.id WHERE l.book = ?1",
        )?;
        let rows = linked.query_map([book_id], |row| row.get::<_, String>(0))?;
        rows.collect()
    };
    let current = normalise(resolve().map_err(|error| error.to_string())?);
    let mut current_metadata = Fields::new();
    if let Some(patch) = &metadata {
        if !patch.expected.keys().eq(patch.desired.keys()) {
            return Err("Calibre metadata patch does not match its baseline".into());
        }
        for field in patch.desired.keys() {
            current_metadata.insert(
                field.clone(),
                read_field(&tx, book_id, field).map_err(|e| e.to_string())?,
            );
        }
    }
    if metadata.as_ref().is_some_and(|patch| patch.preserve_tags) {
        desired = current.clone();
    }
    let have_same_tags = current.keys().eq(desired.keys());
    let have_same_fields = metadata
        .as_ref()
        .is_none_or(|patch| current_metadata == patch.desired);
    if have_same_tags && have_same_fields && epub.is_none() {
        return Ok(TagWrite::Applied {
            tags: current.into_values().collect(),
            metadata: current_metadata,
        });
    }
    if (!have_same_tags && !current.keys().eq(normalise(expected_tags).keys()))
        || metadata.as_ref().is_some_and(|patch| {
            patch.expected.iter().any(|(key, expected)| {
                current_metadata[key] != *expected && current_metadata[key] != patch.desired[key]
            })
        })
    {
        return Ok(TagWrite::Conflict {
            tags: current.into_values().collect(),
            metadata: current_metadata,
        });
    }

    let opf_backup = crate::calibre_delete::OpfRefresh::prepare(&tx, path, book_id, uuid).ok();

    // Based on the Calibre GitHub schema and Cache.mark_as_dirty (original
    // implementation here): https://github.com/kovidgoyal/calibre/blob/c9f436285b13a7685e6eeb5b9fb4377787277211/resources/metadata_sqlite.sql
    // https://github.com/kovidgoyal/calibre/blob/c9f436285b13a7685e6eeb5b9fb4377787277211/src/calibre/db/cache.py#L2248-L2272
    let write = || -> rusqlite::Result<Vec<String>> {
        let names = if have_same_tags {
            current.values().cloned().collect()
        } else {
            let mut stmt = tx.prepare("SELECT id, name FROM tags ORDER BY id")?;
            let existing = stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut found = BTreeMap::new();
            for row in existing {
                let (id, name) = row?;
                found.entry(name.to_lowercase()).or_insert((id, name));
            }

            let mut keep = HashSet::new();
            let mut names = Vec::new();
            for (lowercase, name) in desired {
                // Keep Calibre's existing spelling without renaming shared tags.
                let (id, canonical) = if let Some(value) = found.remove(&lowercase) {
                    value
                } else {
                    tx.execute("INSERT INTO tags(name) VALUES (?1)", [&name])?;
                    (tx.last_insert_rowid(), name)
                };
                tx.execute(
                    "INSERT OR IGNORE INTO books_tags_link(book, tag) VALUES (?1, ?2)",
                    params![book_id, id],
                )?;
                keep.insert(id);
                names.push(canonical);
            }
            let mut links = tx.prepare("SELECT tag FROM books_tags_link WHERE book = ?1")?;
            let tag_ids = links
                .query_map([book_id], |row| row.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for id in tag_ids {
                if !keep.contains(&id) {
                    tx.execute(
                        "DELETE FROM books_tags_link WHERE book = ?1 AND tag = ?2",
                        params![book_id, id],
                    )?;
                }
            }
            names
        };
        if let Some(patch) = &metadata {
            for (field, value) in &patch.desired {
                if current_metadata[field] != *value {
                    write_field(&tx, book_id, field, value)?;
                }
            }
            if patch.desired.contains_key("series") {
                current_metadata.insert(
                    "seriesIndex".into(),
                    read_field(&tx, book_id, "seriesIndex")?,
                );
            }
            for field in patch.desired.keys() {
                current_metadata.insert(field.clone(), read_field(&tx, book_id, field)?);
            }
        }
        tx.execute(
            "UPDATE books SET last_modified = strftime('%Y-%m-%d %H:%M:%f+00:00', 'now') WHERE id = ?1",
            [book_id],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO metadata_dirtied(book) VALUES (?1)",
            [book_id],
        )?;
        Ok(names)
    };
    let names = write().map_err(|error| error.to_string())?;
    let opf_stamp = opf_backup.as_ref().and_then(|_| {
        tx.query_row(
            "SELECT last_modified FROM books WHERE id=?1",
            [book_id],
            |r| r.get::<_, String>(0),
        )
        .ok()
    });
    if let Some((book_path, staged_path, expected_md5, subject)) = epub {
        if subject.is_some_and(|mut staged| {
            staged.sort();
            let mut canonical = names.clone();
            canonical.sort();
            staged != canonical
        }) {
            return Ok(TagWrite::RestageEpub { tags: names });
        }
        commit_epub(tx, path, book_id, &book_path, &staged_path, &expected_md5)?;
    } else {
        tx.commit().map_err(|error| error.to_string())?;
    }
    if let (Some(backup), Some(stamp)) = (opf_backup, opf_stamp) {
        if let Ok(tx) = db.transaction_with_behavior(TransactionBehavior::Immediate) {
            let _ = backup.finish(
                tx,
                book_id,
                &stamp,
                (!have_same_tags).then_some(names.as_slice()),
                &current_metadata,
            );
        }
    }
    Ok(TagWrite::Applied {
        tags: names,
        metadata: current_metadata,
    })
}

// The catalog owns the path; do not overwrite a different copy by mistake.
// Keep the original until the catalog transaction has committed.
fn commit_epub(
    tx: Transaction<'_>,
    catalog: &Path,
    id: i64,
    book: &Path,
    staged: &Path,
    expected: &str,
) -> Result<(), String> {
    use md5::{Digest, Md5};
    use std::{
        fs,
        io::{self, Write},
    };
    let err = |e: io::Error| e.to_string();
    let (book_dir, file_name): (String, String) = tx.query_row(
        "SELECT b.path, d.name FROM books b JOIN data d ON b.id=d.book WHERE b.id=?1 AND d.format='EPUB'",
        [id], |r| Ok((r.get(0)?, r.get(1)?)),
    ).map_err(|e| e.to_string())?;
    let root = catalog.parent().ok_or("Missing Calibre root")?;
    let registered = root
        .join(book_dir)
        .join(format!("{file_name}.epub"))
        .canonicalize()
        .map_err(err)?;
    if book != registered
        || !book.starts_with(root)
        || staged == book
        || !staged
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("readest-calibre-") && n.ends_with(".epub"))
    {
        return Err("The EPUB is not the selected Calibre book".into());
    }
    let backup = book.with_extension("epub.readest-backup");
    let next = book.with_extension("epub.readest-pending");
    let move_file = |source: &Path, destination: &Path| {
        crate::calibre_delete::move_without_replacing(source, destination).map_err(err)
    };
    let digest = |path: &Path| -> Result<String, String> {
        let mut hasher = Md5::new();
        io::copy(&mut fs::File::open(path).map_err(err)?, &mut hasher).map_err(err)?;
        Ok(format!("{:x}", hasher.finalize()))
    };
    // A failed unlink after commit must not block all subsequent edits.
    // Retry only when both generations still match the completed write.
    let receipt = book.with_extension("epub.readest-committed");
    if backup.exists() && !next.exists() && receipt.is_file() {
        let hashes = format!("{}:{}", digest(&backup)?, digest(book)?);
        if fs::read_to_string(&receipt).ok().as_deref() == Some(hashes.as_str()) {
            fs::remove_file(&backup).map_err(err)?;
            fs::remove_file(&receipt).map_err(err)?;
        }
    }
    if backup.exists() || next.exists() {
        return Err(format!(
            "An interrupted EPUB write needs recovery beside {}",
            book.display()
        ));
    }
    let mut owns_next = false;
    let result = (|| -> Result<(), String> {
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&next)
            .map_err(err)?;
        owns_next = true;
        let size = io::copy(&mut fs::File::open(staged).map_err(err)?, &mut out).map_err(err)?;
        out.flush().map_err(err)?;
        out.sync_all().map_err(err)?;
        drop(out);
        tx.execute(
            "UPDATE data SET uncompressed_size=?2 WHERE book=?1 AND format='EPUB'",
            params![id, size],
        )
        .map_err(|e| e.to_string())?;
        // Verify the exact file we displaced, then publish only to a free path.
        move_file(book, &backup)?;
        let publish = (|| {
            if digest(&backup)? != expected {
                return Err("The original EPUB changed while Readest was editing it".into());
            }
            move_file(&next, book)
        })();
        if let Err(error) = publish {
            return match move_file(&backup, book) {
                Ok(()) => Err(error),
                Err(restore) => Err(format!(
                    "{error}; original EPUB retained at {}: {restore}",
                    backup.display()
                )),
            };
        }
        owns_next = false;
        if let Err(error) = tx.commit() {
            if let Err(restore) = move_file(book, &next).and_then(|()| move_file(&backup, book)) {
                return Err(format!(
                    "{error}; could not restore original EPUB: {restore}"
                ));
            }
            // Keep the displaced bytes if a folder sync replaced our staged EPUB.
            if let (Ok(displaced), Ok(staged)) = (digest(&next), digest(staged)) {
                if displaced == staged {
                    fs::remove_file(&next).map_err(err)?;
                    return Err(error.to_string());
                }
            }
            return Err(format!("{error}. Original restored. Compare the retained EPUB at {} and move it out before retrying.", next.display()));
        }
        if fs::remove_file(&backup).is_err() {
            if let (Ok(mut file), Ok(hash)) = (
                fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&receipt),
                digest(staged),
            ) {
                let _ = write!(file, "{expected}:{hash}").and_then(|_| file.sync_all());
            }
        }
        Ok(())
    })();
    if owns_next {
        let _ = fs::remove_file(&next);
    }
    result
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub async fn notify_calibre_corruption<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    filename: String,
) -> Result<(), String> {
    use tauri::plugin::PermissionState;
    use tauri_plugin_notification::NotificationExt;
    let notifications = app.notification();
    if notifications
        .permission_state()
        .map_err(|e| e.to_string())?
        != PermissionState::Granted
        && notifications
            .request_permission()
            .map_err(|e| e.to_string())?
            != PermissionState::Granted
    {
        return Err("Notifications are disabled".into());
    }
    notifications
        .builder()
        .title("Readest")
        .body(format!(
        "There is an error while doing Syncing. This file has corrupt metadata.:\nFile: {filename}"
    ))
        .show()
        .map_err(|e| e.to_string())
}
