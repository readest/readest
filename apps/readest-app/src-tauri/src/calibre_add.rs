use quick_xml::escape::escape;
use rusqlite::{functions::FunctionFlags, params, Connection, OpenFlags, TransactionBehavior};
use std::error::Error;
use std::fs;
use std::io::{BufReader, Read, Write};
#[cfg(windows)]
use std::path::Component;
use std::path::Path;
use std::time::Duration;

#[derive(Debug, serde::Deserialize)]
pub struct CalibreImport {
    uuid: String,
    format: String,
    title: String,
    authors: Vec<String>,
    tags: Vec<String>,
    publisher: Option<String>,
    description: Option<String>,
    isbn: Option<String>,
    published: Option<String>,
    language: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
}

#[derive(Debug, serde::Serialize)]
pub struct CalibreAddedBook {
    title: String,
    authors: Vec<String>,
    uuid: String,
    path: String,
    tags: Vec<String>,
    publisher: Option<String>,
    description: Option<String>,
    isbn: Option<String>,
    published: Option<String>,
    language: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
}

#[tauri::command]
pub async fn add_calibre_book<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    catalog_path: String,
    source_path: String,
    expected_library_id: String,
    book: CalibreImport,
) -> Result<CalibreAddedBook, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::calibre_access::with_authorized_catalog(&app, &catalog_path, |catalog| {
            let source = crate::transfer_file::ensure_path_allowed(&app, &source_path)
                .map_err(|e| e.to_string())?;
            add_book(catalog, &source, &expected_library_id, book).map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn safe_component(input: &str) -> String {
    // Match Calibre's Author/Title (id) structure, keeping names portable.
    // Calibre may choose a new transliteration if it later renames the book.
    let safe: String = input
        .chars()
        .take(35)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let safe = safe.trim_matches([' ', '.']);
    let stem = safe.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if safe.is_empty() || reserved {
        "Unknown".into()
    } else {
        safe.into()
    }
}

fn clean(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .collect()
}

fn clean_list(values: Vec<String>, tags: bool) -> Vec<String> {
    let mut keys = std::collections::BTreeSet::new();
    values
        .into_iter()
        .map(|value| {
            let cleaned = clean(&value);
            if tags {
                cleaned.replace(',', ";")
            } else {
                cleaned
            }
        })
        .filter(|value| !value.is_empty() && keys.insert(value.to_lowercase()))
        .collect()
}

pub(crate) fn add_book(
    catalog: &Path,
    source: &Path,
    expected_library: &str,
    book: CalibreImport,
) -> Result<CalibreAddedBook, Box<dyn Error>> {
    let CalibreImport {
        uuid,
        format,
        title,
        authors,
        tags,
        publisher,
        description,
        isbn,
        published,
        language,
        series,
        series_index,
    } = book;
    if uuid.len() != 36
        || !uuid.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err("Invalid Calibre book identity".into());
    }
    let extension = match format.as_str() {
        "EPUB" => "epub",
        "PDF" => "pdf",
        _ => return Err("Only EPUB and PDF can be added to a linked Calibre library".into()),
    };
    if catalog.file_name().and_then(|n| n.to_str()) != Some("metadata.db") || !catalog.is_file() {
        return Err("The linked Calibre catalog is missing".into());
    }
    let catalog = catalog.canonicalize()?;
    #[cfg(windows)]
    if matches!(catalog.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::UNC(..) | std::path::Prefix::VerbatimUNC(..)))
    {
        return Err("Adding books requires a local Calibre library".into());
    }
    let root = catalog.parent().ok_or("Missing Calibre library folder")?;
    let source = source.canonicalize()?;
    if source.starts_with(root) || !source.is_file() {
        return Err("The source must be a local file outside this Calibre library".into());
    }
    let source_file = fs::File::open(&source)?;
    let source_stat = source_file.metadata()?;
    let mut reader = BufReader::new(source_file);
    let mut magic = [0; 5];
    reader.read_exact(&mut magic)?;
    if (extension == "epub" && &magic[..4] != b"PK\x03\x04")
        || (extension == "pdf" && &magic != b"%PDF-")
    {
        return Err("The selected book does not match its format".into());
    }
    for suffix in ["metadata.db-wal", "metadata.db-journal"] {
        if root.join(suffix).try_exists()? {
            return Err("Close Calibre or pause sync and try again".into());
        }
    }
    let title = clean(&title);
    let title = if title.is_empty() {
        "Unknown".into()
    } else {
        title
    };
    let mut authors = clean_list(authors, false);
    if authors.is_empty() {
        authors.push("Unknown".into());
    }
    let mut tags = clean_list(tags, true);
    let normalize = |value: Option<String>| value.map(|s| clean(&s)).filter(|s| !s.is_empty());
    let mut publisher = normalize(publisher);
    let isbn = normalize(isbn);
    let mut series = normalize(series);
    let series_index = series_index.filter(|n| n.is_finite()).unwrap_or(1.0);
    let description = description
        .map(|s| {
            s.chars()
                .filter(|c| !c.is_control() || matches!(c, '\t' | '\r' | '\n'))
                .collect::<String>()
        })
        .filter(|s| !s.trim().is_empty());

    let mut db = Connection::open_with_flags(&catalog, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::ZERO)?;
    db.pragma_update(None, "trusted_schema", false)?;
    db.pragma_update(None, "cache_spill", false)?;
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_INNOCUOUS;
    let generated_uuid = uuid.clone();
    db.create_scalar_function("uuid4", 0, flags, move |_| Ok(generated_uuid.clone()))?;
    // The persistent Calibre insert trigger supplies sort and UUID. Keep the
    // display title intact; Calibre can recompute locale-specific sorting later.
    db.create_scalar_function("title_sort", 1, flags, |ctx| ctx.get::<String>(0))?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Exclusive)?;
    let mode: String = tx.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
    let integrity: String = tx.pragma_query_value(None, "quick_check", |r| r.get(0))?;
    if mode != "delete" || integrity != "ok" {
        return Err("The Calibre catalog is busy or corrupt; nothing was added".into());
    }
    let library_id: String = tx.query_row(
        "SELECT min(uuid) FROM library_id HAVING count(*) = 1",
        [],
        |r| r.get(0),
    )?;
    if library_id != expected_library {
        return Err("The linked Calibre library has changed".into());
    }
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM books b WHERE lower(b.uuid)=lower(?1) OR (b.title=?2 AND EXISTS(SELECT 1 FROM books_authors_link l JOIN authors a ON a.id=l.author WHERE l.book=b.id AND a.name=?3) AND EXISTS(SELECT 1 FROM data d WHERE d.book=b.id AND upper(d.format)=?4)))",
        params![uuid, title, authors[0], format], |r| r.get(0))?;
    if exists {
        return Err("This Calibre book already exists".into());
    }
    if let Some(date) = published.as_deref() {
        let canonical: Option<String> =
            tx.query_row("SELECT date(?1, '+0 days')", [date], |r| r.get(0))?;
        if date.len() != 10 || date < "0102-01-01" || canonical.as_deref() != Some(date) {
            return Err("Invalid Calibre publication date".into());
        }
    }
    if language
        .as_deref()
        .is_some_and(|code| code.len() != 3 || !code.bytes().all(|c| c.is_ascii_lowercase()))
    {
        return Err("Invalid Calibre language code".into());
    }
    let pubdate = format!(
        "{} 00:00:00+00:00",
        published.as_deref().unwrap_or("0101-01-01")
    );
    let catalog_stat = fs::metadata(&catalog)?;

    // Calibre creates a books row first, then assigns its author, path and format.
    // https://github.com/kovidgoyal/calibre/blob/master/src/calibre/db/cache.py
    tx.execute("INSERT INTO books(title,author_sort,pubdate,last_modified) VALUES (?1,?2,?3,strftime('%Y-%m-%d %H:%M:%f+00:00','now'))",
        params![title, authors.join(" & "), pubdate])?;
    let id = tx.last_insert_rowid();
    let row_uuid: String =
        tx.query_row("SELECT uuid FROM books WHERE id=?1", [id], |r| r.get(0))?;
    if row_uuid != uuid {
        return Err("Unsupported Calibre book insert trigger".into());
    }

    let author_dir = safe_component(&authors[0]);
    let title_dir = safe_component(&title);
    let book_dir = format!("{title_dir} ({id})");
    let relative_path = format!("{author_dir}/{book_dir}");
    let file_stem = format!("{title_dir} - {author_dir}");
    let author_path = root.join(&author_dir);
    if !author_path.try_exists()? {
        fs::create_dir(&author_path)?;
    }
    if !author_path.is_dir() || author_path.canonicalize()? != author_path {
        return Err("The Calibre author directory is redirected".into());
    }
    let destination = author_path.join(&book_dir);
    if destination.try_exists()? {
        return Err("The Calibre destination already exists".into());
    }

    tx.execute(
        "UPDATE books SET path=?2 WHERE id=?1",
        params![id, relative_path],
    )?;
    for author in &mut authors {
        tx.execute(
            "INSERT OR IGNORE INTO authors(name,sort) VALUES (?1,?1)",
            [author.as_str()],
        )?;
        tx.execute(
            "INSERT INTO books_authors_link(book,author) SELECT ?1,id FROM authors WHERE name=?2",
            params![id, author.as_str()],
        )?;
        *author = tx.query_row(
            "SELECT name FROM authors WHERE name=?1",
            [author.as_str()],
            |row| row.get(0),
        )?;
    }
    for tag in &mut tags {
        tx.execute(
            "INSERT OR IGNORE INTO tags(name) VALUES (?1)",
            [tag.as_str()],
        )?;
        tx.execute(
            "INSERT INTO books_tags_link(book,tag) SELECT ?1,id FROM tags WHERE name=?2",
            params![id, tag.as_str()],
        )?;
        *tag = tx.query_row(
            "SELECT name FROM tags WHERE name=?1",
            [tag.as_str()],
            |row| row.get(0),
        )?;
    }
    if let Some(name) = publisher.as_mut() {
        tx.execute(
            "INSERT OR IGNORE INTO publishers(name,sort) VALUES (?1,?1)",
            [name.as_str()],
        )?;
        tx.execute("INSERT INTO books_publishers_link(book,publisher) SELECT ?1,id FROM publishers WHERE name=?2", params![id, name.as_str()])?;
        *name = tx.query_row(
            "SELECT name FROM publishers WHERE name=?1",
            [name.as_str()],
            |row| row.get(0),
        )?;
    }
    if let Some(text) = description.as_deref() {
        tx.execute(
            "INSERT INTO comments(book,text) VALUES (?1,?2)",
            params![id, text],
        )?;
    }
    if let Some(isbn) = isbn.as_deref() {
        tx.execute(
            "INSERT INTO identifiers(book,type,val) VALUES (?1,'isbn',?2)",
            params![id, isbn],
        )?;
    }
    if let Some(name) = series.as_mut() {
        tx.execute(
            "INSERT OR IGNORE INTO series(name,sort) VALUES (?1,?1)",
            [name.as_str()],
        )?;
        tx.execute(
            "INSERT INTO books_series_link(book,series) SELECT ?1,id FROM series WHERE name=?2",
            params![id, name.as_str()],
        )?;
        *name = tx.query_row(
            "SELECT name FROM series WHERE name=?1",
            [name.as_str()],
            |row| row.get(0),
        )?;
        tx.execute(
            "UPDATE books SET series_index=?2 WHERE id=?1",
            params![id, series_index],
        )?;
    }
    if let Some(code) = language.as_deref() {
        tx.execute(
            "INSERT OR IGNORE INTO languages(lang_code) VALUES (?1)",
            [code],
        )?;
        tx.execute(
            "INSERT INTO books_languages_link(book,lang_code,item_order)
             SELECT ?1,id,0 FROM languages WHERE lang_code=?2",
            params![id, code],
        )?;
    }
    tx.execute(
        "INSERT INTO data(book,format,uncompressed_size,name) VALUES(?1,?2,?3,?4)",
        params![id, format, source_stat.len(), file_stem],
    )?;

    // Stage both files together on the destination filesystem. A crash before
    // SQL commits never deletes the original; the pending marker left alongside
    // the copy makes any orphan recoverable without guessing or overwriting.
    let staged = author_path.join(format!(".readest-incoming-{uuid}"));
    fs::create_dir(&staged)?;
    let file_name = format!("{file_stem}.{extension}");
    let write = (|| -> Result<(), Box<dyn Error>> {
        let mut output = fs::File::options()
            .write(true)
            .create_new(true)
            .open(staged.join(&file_name))?;
        output.write_all(&magic)?;
        let copied = std::io::copy(&mut reader, &mut output)? + magic.len() as u64;
        if copied != source_stat.len()
            || fs::metadata(&source)?.modified()? != source_stat.modified()?
        {
            return Err("The source book changed while being added".into());
        }
        output.sync_all()?;
        drop(output);
        let mut opf = fs::File::options()
            .write(true)
            .create_new(true)
            .open(staged.join("metadata.opf"))?;
        write!(opf, "<?xml version='1.0' encoding='utf-8'?>\n<package xmlns=\"http://www.idpf.org/2007/opf\" unique-identifier=\"uuid_id\" version=\"2.0\"><metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf\"><dc:identifier opf:scheme=\"calibre\" id=\"calibre_id\">{id}</dc:identifier><dc:identifier opf:scheme=\"uuid\" id=\"uuid_id\">{uuid}</dc:identifier><dc:title>{}</dc:title>", escape(&title))?;
        for author in &authors {
            write!(
                opf,
                "<dc:creator opf:role=\"aut\">{}</dc:creator>",
                escape(author)
            )?;
        }
        for tag in &tags {
            write!(opf, "<dc:subject>{}</dc:subject>", escape(tag))?;
        }
        if let Some(name) = publisher.as_deref() {
            write!(opf, "<dc:publisher>{}</dc:publisher>", escape(name))?;
        }
        if let Some(text) = description.as_deref() {
            write!(opf, "<dc:description>{}</dc:description>", escape(text))?;
        }
        if let Some(isbn) = isbn.as_deref() {
            write!(
                opf,
                "<dc:identifier opf:scheme=\"ISBN\">{}</dc:identifier>",
                escape(isbn)
            )?;
        }
        if let Some(name) = series.as_deref() {
            write!(opf, "<meta name=\"calibre:series\" content=\"{}\"/><meta name=\"calibre:series_index\" content=\"{series_index}\"/>", escape(name))?;
        }
        write!(
            opf,
            "<dc:date>{}T00:00:00+00:00</dc:date>",
            published.as_deref().unwrap_or("0101-01-01")
        )?;
        if let Some(code) = language.as_deref() {
            write!(opf, "<dc:language>{code}</dc:language>")?;
        }
        write!(opf, "</metadata></package>")?;
        opf.sync_all()?;
        drop(opf);
        fs::write(staged.join(".readest-incoming"), relative_path.as_bytes())?;
        let now = fs::metadata(&catalog)?;
        if now.len() != catalog_stat.len() || now.modified()? != catalog_stat.modified()? {
            return Err("The Calibre catalog was replaced while adding this book".into());
        }
        fs::rename(&staged, &destination)?;
        if let Err(error) = tx.commit() {
            if fs::rename(&destination, &staged).is_err() {
                return Err(
                    "The library changed; an uncommitted copy remains in the destination".into(),
                );
            }
            return Err(error.into());
        }
        let _ = fs::remove_file(destination.join(".readest-incoming"));
        Ok(())
    })();
    if let Err(error) = write {
        // Only remove files we created in our own uniquely allocated stage.
        for file in [file_name.as_str(), "metadata.opf", ".readest-incoming"] {
            let _ = fs::remove_file(staged.join(file));
        }
        let _ = fs::remove_dir(staged);
        return Err(error);
    }
    Ok(CalibreAddedBook {
        uuid,
        path: format!("{relative_path}/{file_name}"),
        title,
        authors,
        tags,
        publisher,
        description,
        isbn,
        published,
        language,
        series,
        series_index: Some(series_index),
    })
}
