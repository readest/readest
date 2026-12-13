use md5::{Digest, Md5};
use quick_xml::{events::Event, Reader};
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
};
use std::collections::BTreeMap;
use std::error::Error;
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path};
use std::time::{Duration, SystemTime};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[tauri::command]
pub async fn delete_calibre_book<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    catalog_path: String,
    book_path: String,
    expected_library_id: String,
    uuid: String,
    expected: Option<String>,
) -> std::result::Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::calibre_access::with_authorized_catalog(&app, &catalog_path, |catalog| {
            let book = crate::transfer_file::ensure_path_allowed(&app, &book_path)
                .map_err(|e| e.to_string())?;
            delete_book(
                catalog,
                &book,
                &expected_library_id,
                &uuid,
                expected.as_deref(),
            )
            .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn move_calibre_book<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    catalog_path: String,
    book_path: String,
    expected_library_id: String,
    uuid: String,
    destination_parent: String,
    expected: Option<String>,
) -> std::result::Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::calibre_access::with_authorized_catalog(&app, &catalog_path, |catalog| {
            let allowed = |path| {
                crate::transfer_file::ensure_path_allowed(&app, path).map_err(|e| e.to_string())
            };
            let book = allowed(&book_path)?;
            let destination = allowed(&destination_parent)?;
            relocate_book(
                catalog,
                &book,
                &expected_library_id,
                &uuid,
                Some(&destination),
                expected.as_deref(),
            )
            .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
const CONFLICT: &str = "The Calibre book changed; refresh the library and try again.";

// A dot/parent component, Windows alternate stream, or absolute path cannot be a catalogue name.
fn valid_part(part: &str) -> bool {
    !part.is_empty()
        && !matches!(part, "." | "..")
        && !part.contains(['/', '\\', ':', '\0'])
        && Path::new(part)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

fn validate_opf(path: &Path, uuid: &str) -> Result<()> {
    validate_opf_xml(&fs::read_to_string(path)?, uuid)
}

fn validate_opf_xml(xml: &str, uuid: &str) -> Result<()> {
    let mut reader = Reader::from_str(xml);
    let mut identifier = false;
    let mut ids = Vec::new();
    let mut depth = 0usize;
    loop {
        match reader.read_event()? {
            Event::Start(tag) => {
                if depth == 0 && tag.local_name().as_ref() != b"package" {
                    return Err("Invalid Calibre metadata.opf".into());
                }
                depth += 1;
                identifier = tag.local_name().as_ref() == b"identifier"
                    && tag
                        .try_get_attribute("id")?
                        .is_some_and(|attr| attr.value.as_ref() == b"uuid_id");
            }
            Event::Text(text) if identifier => ids.push(text.decode()?.into_owned()),
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or("Invalid Calibre metadata.opf")?;
                identifier = false;
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 || ids.len() != 1 || !ids[0].trim().eq_ignore_ascii_case(uuid) {
        return Err(
            "The book metadata is missing, corrupt, or refers to a different Calibre book".into(),
        );
    }
    Ok(())
}

// Calibre uses the trash directory's mtime as the deletion date, not the
// time it entered .caltrash. A rename alone preserves the old timestamp.
// https://github.com/kovidgoyal/calibre/blob/c9f436285b13a7685e6eeb5b9fb4377787277211/src/calibre/db/backend.py
fn stamp_trash_date(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    let dir = {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES | FILE_FLAG_BACKUP_SEMANTICS for a directory handle.
        fs::OpenOptions::new()
            .access_mode(0x100)
            .custom_flags(0x0200_0000)
            .open(path)?
    };
    #[cfg(not(windows))]
    let dir = fs::File::open(path)?;
    dir.set_times(fs::FileTimes::new().set_modified(SystemTime::now()))
}
/// Calibre's own remove_books refreshes the metadata backup before trashing.
/// An external pending backup can contain changes we cannot safely reconstruct.
/// https://github.com/kovidgoyal/calibre/blob/c9f436285b13a7685e6eeb5b9fb4377787277211/src/calibre/db/cache.py
pub(crate) fn metadata_backup_dirty(tx: &Transaction<'_>, id: i64) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM metadata_dirtied WHERE book=?1) OR EXISTS(SELECT 1 FROM annotations_dirtied WHERE book=?1)",
        [id],
        |row| row.get(0),
    )
}

pub(crate) struct OpfRefresh {
    original: String,
    path: std::path::PathBuf,
}

impl OpfRefresh {
    pub(crate) fn prepare(
        tx: &Transaction<'_>,
        catalog: &Path,
        id: i64,
        uuid: &str,
    ) -> Result<Self> {
        if metadata_backup_dirty(tx, id)? {
            return Err("Calibre metadata backup already has pending changes".into());
        }
        let (book_dir,): (String,) =
            tx.query_row("SELECT path FROM books WHERE id=?1", [id], |r| {
                Ok((r.get(0)?,))
            })?;
        let root = catalog.canonicalize()?;
        let root = root.parent().ok_or("Missing Calibre library folder")?;
        let parts: Vec<_> = book_dir.split('/').collect();
        if parts.len() != 2
            || !parts.iter().all(|part| valid_part(part))
            || parts[0].starts_with('.')
            || !parts[1].ends_with(&format!(" ({id})"))
        {
            return Err("Unexpected Calibre book directory".into());
        }
        let path = root.join(parts[0]).join(parts[1]).join("metadata.opf");
        if !fs::symlink_metadata(&path)?.is_file() || path.canonicalize()? != path {
            return Err("Unexpected Calibre metadata backup path".into());
        }
        let original = fs::read_to_string(&path)?;
        validate_opf_xml(&original, uuid)?;
        Ok(Self { original, path })
    }

    /// The catalog edit committed first. If anything fails here, the backup
    /// stays marked dirty and Readest won't delete the only fresh metadata.
    pub(crate) fn finish(
        self,
        tx: Transaction<'_>,
        id: i64,
        stamp: &str,
        tags: Option<&[String]>,
        fields: &BTreeMap<String, Option<String>>,
    ) -> Result<()> {
        let version: String =
            tx.query_row("SELECT last_modified FROM books WHERE id=?1", [id], |r| {
                r.get(0)
            })?;
        let annotations_dirty: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM annotations_dirtied WHERE book=?1)",
            [id],
            |r| r.get(0),
        )?;
        if version != stamp || annotations_dirty || fs::read_to_string(&self.path)? != self.original
        {
            return Err(CONFLICT.into());
        }
        let languages = if fields.contains_key("language") {
            let mut statement = tx.prepare(
                "SELECT l.lang_code FROM languages l JOIN books_languages_link bl ON bl.lang_code=l.id WHERE bl.book=?1 ORDER BY bl.item_order, bl.id",
            )?;
            let codes = statement.query_map([id], |row| row.get::<_, String>(0))?;
            Some(codes.collect::<rusqlite::Result<Vec<_>>>()?)
        } else {
            None
        };
        let updated = refresh_opf_xml(&self.original, tags, fields, languages.as_deref())?;
        let pending = self.path.with_extension("opf.readest-pending");
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pending)?;
        let result = (|| -> Result<()> {
            file.write_all(updated.as_bytes())?;
            file.sync_all()?;
            drop(file);
            if fs::read_to_string(&self.path)? != self.original {
                return Err(CONFLICT.into());
            }
            // Update only the known changed fields while preserving all other
            // original metadata including custom fields and identifiers.
            fs::rename(&pending, &self.path)?;
            tx.execute("DELETE FROM metadata_dirtied WHERE book=?1", [id])?;
            tx.commit()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&pending);
        }
        result
    }
}

fn refresh_opf_xml(
    xml: &str,
    tags: Option<&[String]>,
    fields: &BTreeMap<String, Option<String>>,
    languages: Option<&[String]>,
) -> Result<String> {
    let mut reader = Reader::from_str(xml);
    let mut depth = 0usize;
    let mut metadata = false;
    let mut ranges = Vec::new();
    let mut remove_from = None;
    let end = loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event()?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                if depth == 1 && tag.name().as_ref() == b"metadata" {
                    metadata = matches!(event, Event::Start(_));
                }
                if metadata && depth == 2 {
                    let remove = match tag.name().as_ref() {
                        b"dc:subject" => tags.is_some(),
                        b"dc:description" => fields.contains_key("description"),
                        b"dc:publisher" => fields.contains_key("publisher"),
                        b"dc:date" => fields.contains_key("published"),
                        b"dc:language" => languages.is_some(),
                        b"meta" => tag.try_get_attribute("name")?.is_some_and(|attr| {
                            match attr.value.as_ref() {
                                b"calibre:series" => fields.contains_key("series"),
                                b"calibre:series_index" => fields.contains_key("seriesIndex"),
                                _ => false,
                            }
                        }),
                        b"dc:identifier" if fields.contains_key("isbn") => tag
                            .try_get_attribute("opf:scheme")?
                            .is_some_and(|attr| attr.value.eq_ignore_ascii_case(b"isbn")),
                        _ => false,
                    };
                    if remove {
                        if matches!(event, Event::Empty(_)) {
                            ranges.push((start, reader.buffer_position() as usize));
                        } else {
                            remove_from = Some(start);
                        }
                    }
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
            }
            Event::End(tag) => {
                depth = depth.checked_sub(1).ok_or("Invalid Calibre metadata")?;
                if metadata && depth == 2 {
                    if let Some(from) = remove_from.take() {
                        ranges.push((from, reader.buffer_position() as usize));
                    }
                }
                if metadata && depth == 1 && tag.name().as_ref() == b"metadata" {
                    break start;
                }
            }
            Event::Eof => return Err("Unsupported Calibre metadata backup structure".into()),
            _ => {}
        }
    };
    let mut out = String::new();
    let mut cursor = 0;
    for (from, to) in ranges {
        out.push_str(&xml[cursor..from]);
        cursor = to;
    }
    out.push_str(&xml[cursor..end]);
    let mut add = |before: &str, value: &str, after: &str| -> Result<()> {
        if value.chars().any(|c| matches!(c, '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}')) {
            return Err("Invalid XML metadata text".into());
        }
        out.push_str(before);
        out.push_str(&quick_xml::escape::escape(value));
        out.push_str(after);
        out.push_str("\n    ");
        Ok(())
    };
    for tag in tags.into_iter().flatten() {
        add("<dc:subject>", tag, "</dc:subject>")?;
    }
    for (field, before, after) in [
        ("description", "<dc:description>", "</dc:description>"),
        ("publisher", "<dc:publisher>", "</dc:publisher>"),
        (
            "isbn",
            "<dc:identifier opf:scheme=\"ISBN\">",
            "</dc:identifier>",
        ),
    ] {
        if let Some(Some(value)) = fields.get(field) {
            add(before, value, after)?;
        }
    }
    if let Some(date) = fields.get("published") {
        add(
            "<dc:date>",
            &format!("{}T00:00:00+00:00", date.as_deref().unwrap_or("0101-01-01")),
            "</dc:date>",
        )?;
    }
    for code in languages.unwrap_or(&[]) {
        add("<dc:language>", code, "</dc:language>")?;
    }
    for (field, open) in [
        ("series", "<meta name=\"calibre:series\" content=\""),
        (
            "seriesIndex",
            "<meta name=\"calibre:series_index\" content=\"",
        ),
    ] {
        if let Some(Some(value)) = fields.get(field) {
            add(open, value, "\"/>")?;
        }
    }
    out.push_str(&xml[end..]);
    Ok(out)
}
fn file_stamp(path: &Path, hash: &mut Md5) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || path.canonicalize()? != path {
        return Err("Calibre files must be ordinary files within the linked folder".into());
    }
    // Hash bytes, not just length/mtime: synced replacements often preserve those.
    hash.update(meta.len().to_le_bytes());
    io::copy(&mut fs::File::open(path)?, hash)?;
    if fs::metadata(path)?.modified()? != meta.modified()?
        || fs::metadata(path)?.len() != meta.len()
    {
        return Err(CONFLICT.into());
    }
    Ok(())
}

fn folder_stamp(path: &Path, hash: &mut Md5) -> Result<()> {
    if path.canonicalize()? != path {
        return Err("The linked Calibre book contains a redirected path".into());
    }
    let mut entries = fs::read_dir(path)?.collect::<std::result::Result<Vec<_>, _>>()?;
    entries.sort_unstable_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let name = name.to_str().ok_or("Invalid Calibre filename")?;
        if !valid_part(name) || name.starts_with(".syncthing.") || name.starts_with("~syncthing~") {
            return Err("Wait for the Calibre book folder to finish syncing".into());
        }
        let kind = entry.file_type()?;
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        hash.update([u8::from(kind.is_dir())]);
        if kind.is_dir() {
            folder_stamp(&entry.path(), hash)?;
        } else {
            file_stamp(&entry.path(), hash)?;
        }
    }
    hash.update(0u64.to_le_bytes());
    Ok(())
}

fn occupied(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

pub(crate) fn move_without_replacing(source: &Path, destination: &Path) -> io::Result<()> {
    if occupied(destination)? {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Calibre destination already exists",
        ));
    }
    #[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let source = CString::new(source.as_os_str().as_bytes())?;
        let destination = CString::new(destination.as_os_str().as_bytes())?;
        // RENAME_NOREPLACE prevents an empty directory created by another
        // process between our checks from being overwritten. Use the syscall
        // so the app does not depend on a newer Bionic symbol at load time.
        #[cfg(target_vendor = "apple")]
        let ret =
            unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(not(target_vendor = "apple"))]
        let ret = unsafe {
            libc::syscall(
                libc::SYS_renameat2,
                libc::AT_FDCWD,
                source.as_ptr(),
                libc::AT_FDCWD,
                destination.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        if ret == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
        }
        let wide = |path: &Path| -> io::Result<Vec<u16>> {
            let mut units: Vec<_> = path.as_os_str().encode_wide().collect();
            if units.contains(&0) {
                return Err(io::Error::from(io::ErrorKind::InvalidInput));
            }
            units.push(0);
            Ok(units)
        };
        let from = wide(source)?;
        let to = wide(destination)?;
        // No MOVEFILE_REPLACE_EXISTING, even if a sync arrives after the check.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}
pub(crate) fn delete_book(
    catalog: &Path,
    selected: &Path,
    library: &str,
    uuid: &str,
    expected: Option<&str>,
) -> Result<Option<String>> {
    relocate_book(catalog, selected, library, uuid, None, expected)
}

fn relocate_book(
    catalog: &Path,
    selected: &Path,
    library: &str,
    uuid: &str,
    destination_parent: Option<&Path>,
    expected: Option<&str>,
) -> Result<Option<String>> {
    if catalog.file_name().and_then(|n| n.to_str()) != Some("metadata.db") || !catalog.is_file() {
        return Err("The linked Calibre catalog is missing".into());
    }
    let catalog = catalog.canonicalize()?;
    #[cfg(windows)]
    if matches!(
        catalog.components().next(),
        Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::UNC(..) | std::path::Prefix::VerbatimUNC(..))
    ) {
        return Err("Book operations require a local Calibre library".into());
    }
    let root = catalog.parent().ok_or("Missing Calibre library folder")?;
    for suffix in ["metadata.db-wal", "metadata.db-journal"] {
        if root.join(suffix).try_exists()? {
            return Err("Close Calibre or pause sync and try again".into());
        }
    }
    let mut db = Connection::open_with_flags(&catalog, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::ZERO)?;
    if destination_parent.is_some() {
        // SQLite resolves the title-sort trigger even for a path-only update.
        // Match the existing metadata bridge: changing title is forbidden.
        db.create_scalar_function(
            "title_sort",
            1,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8
                | rusqlite::functions::FunctionFlags::SQLITE_INNOCUOUS,
            |_| -> rusqlite::Result<String> { Err(rusqlite::Error::InvalidQuery) },
        )?;
    }
    db.pragma_update(None, "trusted_schema", false)?;
    // Stay in rollback-journal mode and keep pages in memory until commit so
    // we can detect an out-of-band catalogue replacement after staging SQL.
    db.pragma_update(None, "cache_spill", false)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Exclusive)?;
    let mode: String = tx.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
    let integrity: String = tx.pragma_query_value(None, "quick_check", |r| r.get(0))?;
    if mode != "delete" || integrity != "ok" {
        return Err("The Calibre catalog is busy or corrupt; nothing was changed".into());
    }
    let id: String = tx.query_row(
        "SELECT min(uuid) FROM library_id HAVING count(*) = 1",
        [],
        |r| r.get(0),
    )?;
    if id != library {
        return Err("The linked Calibre library has changed; nothing was touched".into());
    }
    let (book_id, book_dir, has_cover): (i64, String, bool) = tx.query_row(
        "SELECT id, path, has_cover FROM books WHERE lower(uuid)=lower(?1) AND (SELECT count(*) FROM books WHERE lower(uuid)=lower(?1))=1",
        [uuid],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let parts: Vec<_> = book_dir.split('/').collect();
    if book_id <= 0
        || parts.len() != 2
        || !parts.iter().all(|part| valid_part(part))
        || parts[0].starts_with('.')
        || !parts[1].ends_with(&format!(" ({book_id})"))
    {
        return Err("Unexpected Calibre book directory".into());
    }
    let duplicate = tx
        .query_row(
            "SELECT id FROM books WHERE id<>?1 AND lower(path)=lower(?2)",
            params![book_id, book_dir],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    if duplicate.is_some() {
        return Err("More than one Calibre book uses this directory".into());
    }

    let source = root.join(parts[0]).join(parts[1]);
    let selected = selected.canonicalize()?;
    if source.canonicalize()? != source || !source.is_dir() {
        return Err("The linked Calibre book folder has moved or is incomplete".into());
    }
    let mut found = false;
    {
        let mut query =
            tx.prepare("SELECT name, format, uncompressed_size FROM data WHERE book=?1")?;
        let mut rows = query.query([book_id])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(0)?;
            let format: String = row.get(1)?;
            let size: u64 = row.get(2)?;
            if !valid_part(&name)
                || !format.bytes().all(|c| c.is_ascii_alphanumeric())
                || format.is_empty()
            {
                return Err("Invalid Calibre format path".into());
            }
            let file = source.join(format!("{name}.{}", format.to_ascii_lowercase()));
            let canonical = file.canonicalize()?;
            if canonical.parent() != Some(&source) || fs::symlink_metadata(&file)?.len() != size {
                return Err("The Calibre book's files are missing or incomplete".into());
            }
            found |= canonical == selected;
        }
    }
    if !found || (has_cover && !source.join("cover.jpg").is_file()) {
        return Err("The Calibre book's files are missing or incomplete".into());
    }
    validate_opf(&source.join("metadata.opf"), uuid)?;
    if destination_parent.is_none() && metadata_backup_dirty(&tx, book_id)? {
        return Err("Calibre has pending metadata changes for this book. Refresh its metadata backup in Calibre, then try Delete again.".into());
    }

    // Keep Calibre's two-level parent / "Title (id)" layout and existing
    // formats. This explicit action does not change author metadata.
    let move_target = if let Some(parent) = destination_parent {
        let parent = parent.canonicalize()?;
        let name = parent
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid Calibre destination")?;
        if parent.parent() != Some(root)
            || !parent.is_dir()
            || !valid_part(name)
            || name.starts_with('.')
        {
            return Err("Choose a top-level folder inside this Calibre library".into());
        }
        let next_path = format!("{name}/{}", parts[1]);
        let destination = parent.join(parts[1]);
        if destination == source
            || occupied(&destination)?
            || tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE lower(path)=lower(?1))",
                [&next_path],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err("A Calibre book already uses this destination".into());
        }
        Some((next_path, destination))
    } else {
        None
    };
    let stamp = |dir: &Path| -> Result<_> {
        let mut hash = Md5::new();
        folder_stamp(dir, &mut hash)?;
        Ok(hash)
    };
    // Stat the pathname without opening a second descriptor. On Unix, closing
    // such a descriptor would also release the process's SQLite locks.
    let catalog_stamp = || -> Result<_> {
        let metadata = fs::symlink_metadata(&catalog)?;
        if !metadata.is_file() || catalog.canonicalize()? != catalog {
            return Err(CONFLICT.into());
        }
        Ok((
            metadata.len(),
            metadata.modified()?,
            metadata.created().ok(),
        ))
    };
    let catalog_version = catalog_stamp()?;
    let mut fingerprint = stamp(&source)?;
    let folder_hash = fingerprint.clone().finalize();
    fingerprint.update(format!("{catalog_version:?}").as_bytes());
    if let Some((path, _)) = &move_target {
        fingerprint.update([1]);
        fingerprint.update(path.as_bytes());
    }
    let fingerprint = format!("{:x}", fingerprint.finalize());
    let Some(expected) = expected else {
        return Ok(Some(fingerprint));
    };
    if fingerprint != expected {
        return Err(CONFLICT.into());
    }

    let (destination, next_file) = if let Some((next_path, destination)) = move_target {
        if tx.execute(
            "UPDATE books SET path=?2 WHERE id=?1 AND path=?3",
            params![book_id, next_path, book_dir],
        )? != 1
        {
            return Err(CONFLICT.into());
        }
        let filename = selected
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid Calibre filename")?;
        (destination, Some(format!("{next_path}/{filename}")))
    } else {
        // Follow Calibre's remove_books: move the complete book to native Calibre
        // trash, then delete the row (its books_delete_trg removes standard links).
        // https://github.com/kovidgoyal/calibre/blob/master/src/calibre/db/backend.py
        let mut trash = root.to_path_buf();
        for dir in [".caltrash", "b"] {
            trash.push(dir);
            if !trash.try_exists()? {
                fs::create_dir(&trash)?;
            }
            if !trash.is_dir() || trash.canonicalize()? != trash {
                return Err("The Calibre trash path has been redirected".into());
            }
        }
        let destination = trash.join(book_id.to_string());
        if destination.try_exists()? {
            return Err("This Calibre book already has a recovery copy; restore it first".into());
        }

        // Calibre registers custom-column delete triggers only on its own connections.
        {
            let mut columns = tx.prepare("SELECT id, normalized FROM custom_columns")?;
            let mut rows = columns.query([])?;
            while let Some(row) = rows.next()? {
                let id: u64 = row.get(0)?;
                let normalized: bool = row.get(1)?;
                let table = if normalized {
                    format!("books_custom_column_{id}_link")
                } else {
                    format!("custom_column_{id}")
                };
                tx.execute(&format!("DELETE FROM {table} WHERE book=?1"), [book_id])?;
            }
        }
        for table in ["metadata_dirtied", "annotations_dirtied"] {
            if tx
                .query_row(
                    "SELECT 1 FROM sqlite_schema WHERE name=?1 AND type='table'",
                    [table],
                    |_| Ok(()),
                )
                .optional()?
                .is_some()
            {
                tx.execute(&format!("DELETE FROM {table} WHERE book=?1"), [book_id])?;
            }
        }
        if tx.execute(
            "DELETE FROM books WHERE id=?1 AND lower(uuid)=lower(?2)",
            params![book_id, uuid],
        )? != 1
        {
            return Err(CONFLICT.into());
        }
        (destination, None)
    };

    let rename = if next_file.is_some() {
        move_without_replacing
    } else {
        |from: &Path, to: &Path| fs::rename(from, to)
    };
    rename(&source, &destination)?;
    // If a non-SQLite writer changed bytes after validation, restore instead.
    // A crash between rename and commit leaves all files together at the
    // selected destination (or Calibre trash), while SQLite rolls back.
    let finish = (|| -> Result<()> {
        if stamp(&destination)?.finalize() != folder_hash || catalog_stamp()? != catalog_version {
            return Err(CONFLICT.into());
        }
        if next_file.is_none() {
            stamp_trash_date(&destination)?;
        }
        tx.commit()?;
        Ok(())
    })();
    if let Err(error) = finish {
        if occupied(&source)? || rename(&destination, &source).is_err() {
            return Err(format!(
                "Could not restore the folder automatically; the original is at {}",
                destination.display()
            )
            .into());
        }
        return Err(error);
    }
    if next_file.is_some() {
        // Match Calibre: tidy only an empty source parent, not other books or files.
        if let Some(parent) = source.parent() {
            let _ = fs::remove_dir(parent);
        }
    }
    Ok(next_file)
}

#[cfg(test)]
mod opf_tests {
    use super::*;

    #[test]
    fn publisher_edit_preserves_unedited_opf_fields() {
        let xml = r#"<package><metadata><dc:subject id="keep">Science</dc:subject><dc:publisher>Old</dc:publisher><meta name="custom" content="keep"/></metadata></package>"#;
        let fields = BTreeMap::from([("publisher".to_owned(), Some("New".to_owned()))]);
        let updated = refresh_opf_xml(xml, None, &fields, None).unwrap();
        assert!(updated.contains(r#"<dc:subject id="keep">Science</dc:subject>"#));
        assert!(updated.contains(r#"<meta name="custom" content="keep"/>"#));
        assert!(updated.contains("<dc:publisher>New</dc:publisher>"));
        assert!(!updated.contains("<dc:publisher>Old</dc:publisher>"));
    }
}
