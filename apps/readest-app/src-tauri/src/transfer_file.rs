// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Upload files from disk to a remote server over HTTP.
//!
//! Download files from a remote HTTP server to disk.

use futures_util::TryStreamExt;
use serde::{ser::Serializer, Deserialize, Serialize};
use tauri::{command, ipc::Channel, AppHandle, Manager};
use tauri_plugin_fs::FsExt;
use tokio::{
    fs::File,
    io::{AsyncWriteExt, BufWriter},
    sync::Notify,
};
use tokio_util::codec::{BytesCodec, FramedRead};

use read_progress_stream::ReadProgressStream;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, LazyLock, Mutex},
};

type Result<T> = std::result::Result<T, Error>;

// The TransferStats struct tracks both transfer speed and cumulative transfer progress.
pub struct TransferStats {
    accumulated_chunk_len: usize, // Total length of chunks transferred in the current period
    accumulated_time: u128,       // Total time taken for the transfers in the current period
    pub transfer_speed: u64,      // Calculated transfer speed in bytes per second
    pub total_transferred: u64,   // Cumulative total of all transferred data
    start_time: Instant,          // Time when the current period started
    granularity: u32, // Time period (in milliseconds) over which the transfer speed is calculated
}

impl TransferStats {
    // Initializes a new TransferStats instance with the specified granularity.
    pub fn start(granularity: u32) -> Self {
        Self {
            accumulated_chunk_len: 0,
            accumulated_time: 0,
            transfer_speed: 0,
            total_transferred: 0,
            start_time: Instant::now(),
            granularity,
        }
    }
    // Records the transfer of a data chunk and updates both transfer speed and total progress.
    pub fn record_chunk_transfer(&mut self, chunk_len: usize) {
        let now = Instant::now();
        let it_took = now.duration_since(self.start_time).as_millis();
        self.accumulated_chunk_len += chunk_len;
        self.total_transferred += chunk_len as u64;
        self.accumulated_time += it_took;

        // Calculate transfer speed if accumulated time exceeds granularity.
        if self.accumulated_time >= self.granularity as u128 {
            self.transfer_speed =
                (self.accumulated_chunk_len as u128 / self.accumulated_time * 1024) as u64;
            self.accumulated_chunk_len = 0;
            self.accumulated_time = 0;
        }

        // Reset the start time for the next period.
        self.start_time = now;
    }
}

// Provides a default implementation for TransferStats with a granularity of 500 milliseconds.
impl Default for TransferStats {
    fn default() -> Self {
        Self::start(500) // Default granularity is 500 ms
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Request(#[from] reqwest::Error),
    #[error("{0}")]
    ContentLength(String),
    #[error("request failed with status code {0}: {1}")]
    HttpErrorCode(u16, String),
    #[error("permission denied: path not in filesystem scope: {0}")]
    Forbidden(String),
    #[error("the download was cancelled")]
    Cancelled,
}

/// Reject paths the webview must not be allowed to target: relative paths and
/// any `..` parent-directory traversal. `fs_scope().is_allowed` is a glob match,
/// so a `..` segment could otherwise escape an allowed prefix.
fn has_disallowed_components(file_path: &str) -> bool {
    let path = std::path::Path::new(file_path);
    !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}

/// Resolve existing ancestors too, so a new download beneath a symlink is
/// checked against the directory where it will actually be written.
fn resolve_path(path: &Path) -> std::io::Result<PathBuf> {
    let mut ancestor = path;
    let mut missing = Vec::new();
    loop {
        match std::fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let mut resolved = std::fs::canonicalize(ancestor)?;
                for name in missing.iter().rev() {
                    resolved.push(name);
                }
                return Ok(resolved);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(name) = ancestor.file_name() else {
                    return Err(error);
                };
                missing.push(name.to_os_string());
                let Some(parent) = ancestor.parent() else {
                    return Err(error);
                };
                ancestor = parent;
            }
            Err(error) => return Err(error),
        }
    }
}

fn is_within_app_storage(file_path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| file_path.starts_with(root))
}

/// A custom data location keeps every file beneath a folder named `Readest`,
/// which the `**/Readest/**/*` fs capability already grants to the fs plugin.
/// Match a whole path component so `Readest-agent.plist` stays foreign.
fn is_within_data_dir(file_path: &Path) -> bool {
    file_path.components().any(|c| c.as_os_str() == "Readest")
}

/// Refuse `..` before resolving, so neither traversal nor a symlink can carry
/// a path out of the folder its spelling names.
fn resolve_request(file_path: &str) -> std::result::Result<PathBuf, Error> {
    if has_disallowed_components(file_path) {
        return Err(Error::Forbidden(file_path.to_string()));
    }
    Ok(resolve_path(Path::new(file_path))?)
}

/// Authorize the resolved path against user grants or real application roots.
/// Callers use the returned path for I/O, never the untrusted spelling.
pub(crate) fn ensure_path_allowed<R: tauri::Runtime>(
    app: &AppHandle<R>,
    file_path: &str,
) -> std::result::Result<PathBuf, Error> {
    let resolved = resolve_request(file_path)?;
    let scope = app.fs_scope();
    if scope.is_forbidden(&resolved) {
        return Err(Error::Forbidden(file_path.to_string()));
    }
    let roots: Vec<PathBuf> = [
        app.path().app_data_dir(),
        app.path().app_local_data_dir(),
        app.path().app_config_dir(),
        app.path().app_cache_dir(),
    ]
    .into_iter()
    .filter_map(|root| root.ok().and_then(|root| resolve_path(&root).ok()))
    .collect();
    if scope.is_allowed(&resolved)
        || is_within_app_storage(&resolved, &roots)
        || is_within_data_dir(&resolved)
    {
        return Ok(resolved);
    }
    Err(Error::Forbidden(file_path.to_string()))
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    progress: u64,
    total: u64,
    transfer_speed: u64,
}

fn request(
    client: &reqwest::Client,
    url: &str,
    body: Option<&String>,
    headers: &HashMap<String, String>,
) -> reqwest::RequestBuilder {
    let mut request = match body {
        Some(body) => client.post(url).body(body.clone()),
        None => client.get(url),
    };
    for (key, value) in headers {
        request = request.header(key, value);
    }
    request
}

/// The headers a request keeps when it is redirected. Another server gets only
/// what it needs: anything else can be a secret, such as a custom header the
/// user set for the first one. The same server's https address, which can be on
/// another port, gets all but the credentials, as with reqwest.
fn redirected_headers(
    headers: &HashMap<String, String>,
    from: &reqwest::Url,
    to: &reqwest::Url,
) -> HashMap<String, String> {
    const CREDENTIALS: [&str; 3] = ["authorization", "cookie", "proxy-authorization"];
    const SHARED: [&str; 6] = [
        "accept",
        "content-type",
        "if-range",
        "origin",
        "range",
        "user-agent",
    ];
    if from.origin() == to.origin() {
        return headers.clone();
    }
    let https_upgrade =
        from.scheme() == "http" && to.scheme() == "https" && from.host_str() == to.host_str();
    headers
        .iter()
        .filter(|(key, _)| {
            let key = key.to_ascii_lowercase();
            if https_upgrade {
                !CREDENTIALS.contains(&key.as_str())
            } else {
                SHARED.contains(&key.as_str())
            }
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

/// Sends a request through `client`. Redirects are followed here hop by hop,
/// since reqwest would send custom headers to any host, so neither client may
/// follow them itself. From the first hop to another origin on, the request
/// goes through `verified`, which checks certificates.
async fn send(
    client: &reqwest::Client,
    verified: &reqwest::Client,
    url: &str,
    body: Option<&String>,
    headers: &HashMap<String, String>,
) -> Result<reqwest::Response> {
    use reqwest::StatusCode;

    let mut client = client;
    let mut headers = headers.clone();
    let mut url = reqwest::Url::parse(url).map_err(|e| Error::ContentLength(e.to_string()))?;
    // A request is a POST exactly when it carries a body (see `request`).
    let mut body = body;
    for _ in 0..=10 {
        let response = request(client, url.as_str(), body, &headers).send().await?;
        let status = response.status();
        if !matches!(
            status,
            StatusCode::MOVED_PERMANENTLY
                | StatusCode::FOUND
                | StatusCode::SEE_OTHER
                | StatusCode::TEMPORARY_REDIRECT
                | StatusCode::PERMANENT_REDIRECT
        ) {
            return Ok(response);
        }
        let Some(next) = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|location| location.to_str().ok())
            .and_then(|location| url.join(location).ok())
        else {
            return Ok(response);
        };
        if !matches!(
            status,
            StatusCode::TEMPORARY_REDIRECT | StatusCode::PERMANENT_REDIRECT
        ) {
            body = None;
        }
        if next.origin() != url.origin() {
            client = verified;
            headers = redirected_headers(&headers, &url, &next);
        }
        url = next;
    }
    Err(Error::ContentLength("too many redirects".into()))
}

/// The downloads under way, by the id the webview gave them.
static DOWNLOADS: LazyLock<Mutex<HashMap<u32, Arc<Notify>>>> = LazyLock::new(Default::default);

/// Runs a download until it ends or `cancel_download` is called with its id.
/// Dropping it closes the connection and removes what it has written.
pub(crate) async fn cancellable<T>(
    id: u32,
    download: impl Future<Output = Result<T>>,
) -> Result<T> {
    let cancelled = DOWNLOADS.lock().unwrap().entry(id).or_default().clone();
    let result = tokio::select! {
        result = download => result,
        _ = cancelled.notified() => Err(Error::Cancelled),
    };
    DOWNLOADS.lock().unwrap().remove(&id);
    result
}

#[command]
pub fn cancel_download(id: u32) {
    // It can overtake the download's own start, which then finds this waiting.
    DOWNLOADS
        .lock()
        .unwrap()
        .entry(id)
        .or_default()
        .notify_one();
}

#[command]
#[allow(clippy::too_many_arguments)] // Tauri command surface mirrors the JS caller's options.
pub async fn download_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: u32,
    url: &str,
    file_path: &str,
    headers: HashMap<String, String>,
    body: Option<String>,
    single_threaded: Option<bool>,
    skip_ssl_verification: Option<bool>,
    on_progress: Channel<ProgressPayload>,
) -> Result<HashMap<String, String>> {
    let allowed_path = ensure_path_allowed(&app, file_path)?;
    let download = download_to_path(
        url,
        &allowed_path,
        headers,
        body,
        single_threaded,
        skip_ssl_verification,
        on_progress,
    );
    cancellable(id, download).await
}

// Never expose a partial download at the destination. The guard removes the
// staging file when an error or a cancelled future drops the download.
pub(crate) struct DownloadTempFile(pub(crate) PathBuf);

impl Drop for DownloadTempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (unit, range) = value.split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (range, total) = range.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let decimal = |s: &str| {
        (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            .then(|| s.parse::<u64>().ok())
            .flatten()
    };
    let (start, end, total) = (decimal(start)?, decimal(end)?, decimal(total)?);
    (start <= end && end < total).then_some((start, end, total))
}

async fn download_to_path(
    url: &str,
    file_path: &Path,
    headers: HashMap<String, String>,
    body: Option<String>,
    single_threaded: Option<bool>,
    skip_ssl_verification: Option<bool>,
    on_progress: Channel<ProgressPayload>,
) -> Result<HashMap<String, String>> {
    let metadata = match tokio::fs::metadata(file_path).await {
        Ok(metadata) if metadata.is_dir() => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::IsADirectory,
                format!("is a directory: {}", file_path.display()),
            )
            .into());
        }
        Ok(metadata) => Some(metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let temporary_path =
        file_path.with_file_name(format!(".readest-download-{}.part", uuid::Uuid::new_v4()));
    // Open synchronously so no await point separates creating the file from
    // installing its guard, and write through this handle only: no later
    // open can recreate the path after the guard removes it.
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)?;
    let temporary = DownloadTempFile(temporary_path);
    // Keep a replaced book's permission bits. Best effort: a filesystem that
    // refuses chmod must not fail a download that would otherwise succeed.
    #[cfg(unix)]
    if let Some(metadata) = metadata {
        let _ = file.set_permissions(metadata.permissions());
    }
    #[cfg(not(unix))]
    let _ = metadata;
    let response_headers = download_into_file(
        url,
        File::from_std(file),
        headers,
        body,
        single_threaded,
        skip_ssl_verification,
        on_progress,
    )
    .await?;
    tokio::fs::rename(&temporary.0, file_path).await?;
    Ok(response_headers)
}

// A download fails instead of hanging when it can't connect, or when the
// server sends nothing (response headers included) for READ_TIMEOUT. Tests
// shorten the read timeout so a stall costs them seconds.
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(not(test))]
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(test)]
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) fn download_client() -> reqwest::ClientBuilder {
    reqwest::ClientBuilder::new()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
}

async fn download_into_file(
    url: &str,
    file: File,
    headers: HashMap<String, String>,
    body: Option<String>,
    single_threaded: Option<bool>,
    skip_ssl_verification: Option<bool>,
    on_progress: Channel<ProgressPayload>,
) -> Result<HashMap<String, String>> {
    use futures::stream;
    use std::cmp::min;
    use tokio::io::AsyncSeekExt;

    const PART_SIZE: u64 = 1024 * 1024;

    // `send` follows redirects itself.
    let builder = || download_client().redirect(reqwest::redirect::Policy::none());
    let relaxed = skip_ssl_verification.unwrap_or(false);
    let verified = builder().build()?;
    let client = builder()
        .danger_accept_invalid_certs(relaxed)
        .danger_accept_invalid_hostnames(relaxed)
        .build()?;
    let force_single = single_threaded.unwrap_or(false);

    async fn single_threaded_download(
        client: &reqwest::Client,
        verified: &reqwest::Client,
        url: &str,
        file: File,
        headers: &HashMap<String, String>,
        body: &Option<String>,
        on_progress: Channel<ProgressPayload>,
    ) -> Result<HashMap<String, String>> {
        let response = send(client, verified, url, body.as_ref(), headers).await?;
        if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            return Err(Error::HttpErrorCode(
                response.status().as_u16(),
                "expected a complete download response".into(),
            ));
        }
        if !response.status().is_success() {
            return Err(Error::HttpErrorCode(
                response.status().as_u16(),
                response.text().await.unwrap_or_default(),
            ));
        }

        let mut resp_headers = HashMap::new();
        for (key, value) in response.headers().iter() {
            if let Ok(val_str) = value.to_str() {
                resp_headers.insert(key.to_string(), val_str.to_string());
            }
        }

        let total = response.content_length().unwrap_or(0);
        let mut file = BufWriter::new(file);
        let mut stream = response.bytes_stream();

        let mut stats = TransferStats::default();
        while let Some(chunk) = stream.try_next().await? {
            file.write_all(&chunk).await?;
            stats.record_chunk_transfer(chunk.len());
            let _ = on_progress.send(ProgressPayload {
                progress: stats.total_transferred,
                total,
                transfer_speed: stats.transfer_speed,
            });
        }
        file.flush().await?;

        Ok(resp_headers)
    }

    if force_single {
        return single_threaded_download(
            &client,
            &verified,
            url,
            file,
            &headers,
            &body,
            on_progress,
        )
        .await;
    }

    // Check if server supports range requests
    let mut range_headers = headers.clone();
    range_headers.insert("Range".into(), "bytes=0-0".into());
    let range_resp = send(&client, &verified, url, None, &range_headers).await?;
    let accept_ranges = range_resp
        .headers()
        .get("accept-ranges")
        .map(|v| v.to_str().unwrap_or(""))
        .unwrap_or("")
        .eq_ignore_ascii_case("bytes");
    let probe_range = range_resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(content_range);
    let total = probe_range.map(|(_, _, total)| total).unwrap_or(0);

    let mut resp_headers = HashMap::new();
    for (key, value) in range_resp.headers().iter() {
        if let Ok(val_str) = value.to_str() {
            resp_headers.insert(key.to_string(), val_str.to_string());
        }
    }

    if range_resp.status() != reqwest::StatusCode::PARTIAL_CONTENT
        || !accept_ranges
        || total == 0
        || probe_range != Some((0, 0, total))
    {
        return single_threaded_download(
            &client,
            &verified,
            url,
            file,
            &headers,
            &body,
            on_progress,
        )
        .await;
    }

    // Multi-part download with range access
    let part_count = total.div_ceil(PART_SIZE);
    file.set_len(total).await?;

    let file = Arc::new(tokio::sync::Mutex::new(file));
    let progress = Arc::new(tokio::sync::Mutex::new(TransferStats::default()));

    stream::iter((0..part_count).map(Ok::<_, Error>))
        .try_for_each_concurrent(8, |i| {
            let client = client.clone();
            let verified = verified.clone();
            let file = Arc::clone(&file);
            let progress = Arc::clone(&progress);
            let headers = headers.clone();
            let url = url.to_string();
            let on_progress = on_progress.clone();

            async move {
                let start = i * PART_SIZE;
                let end = min(start + PART_SIZE - 1, total - 1);
                let range_header = format!("bytes={start}-{end}");

                let mut headers = headers;
                headers.insert("Range".into(), range_header);

                let resp = send(&client, &verified, &url, None, &headers).await?;
                if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                    return Err(Error::HttpErrorCode(
                        resp.status().as_u16(),
                        "expected a partial-content download response".into(),
                    ));
                }
                if resp
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(content_range)
                    != Some((start, end, total))
                {
                    return Err(Error::ContentLength(
                        "download response has an unexpected Content-Range".into(),
                    ));
                }
                let bytes = resp.bytes().await?;
                if bytes.len() as u64 != end - start + 1 {
                    return Err(Error::ContentLength(
                        "download response has an unexpected byte length".into(),
                    ));
                }

                {
                    let mut f = file.lock().await;
                    f.seek(std::io::SeekFrom::Start(start)).await?;
                    f.write_all(&bytes).await?;
                }

                {
                    let mut stat = progress.lock().await;
                    stat.record_chunk_transfer(bytes.len());
                    let _ = on_progress.send(ProgressPayload {
                        progress: stat.total_transferred,
                        total,
                        transfer_speed: stat.transfer_speed,
                    });
                }
                Ok(())
            }
        })
        .await?;
    file.lock().await.flush().await?;

    Ok(resp_headers)
}

/// Sends the file inside a multipart form.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadForm {
    /// What comes before the file: the part's boundary and headers.
    head: String,
    /// What comes after it: the closing boundary.
    tail: String,
    skip_ssl_verification: bool,
}

#[command]
#[allow(clippy::too_many_arguments)]
pub async fn upload_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    url: &str,
    file_path: &str,
    method: &str,
    headers: HashMap<String, String>,
    offset: Option<u64>,
    length: Option<u64>,
    form: Option<UploadForm>,
    on_progress: Channel<ProgressPayload>,
) -> Result<String> {
    let allowed_path = ensure_path_allowed(&app, file_path)?;
    upload_from_path(
        url,
        &allowed_path,
        method,
        headers,
        offset,
        length,
        form,
        on_progress,
    )
    .await
}

/// Send the file, or only `length` bytes from `offset` (clamped to the file):
/// Dropbox caps one request at 150 MiB, so a larger book goes up in parts.
#[allow(clippy::too_many_arguments)]
async fn upload_from_path(
    url: &str,
    file_path: &Path,
    method: &str,
    headers: HashMap<String, String>,
    offset: Option<u64>,
    length: Option<u64>,
    form: Option<UploadForm>,
    on_progress: Channel<ProgressPayload>,
) -> Result<String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let mut file = File::open(file_path).await?;
    let file_len = file.metadata().await?.len();
    let start = offset.unwrap_or(0).min(file_len);
    let body_len = length.map_or(file_len - start, |l| l.min(file_len - start));
    file.seek(std::io::SeekFrom::Start(start)).await?;

    let mut client = reqwest::Client::builder();
    let (head, tail) = match form {
        Some(form) => {
            // A redirect would take the server's headers, and the leave to skip the
            // certificate check, to another host.
            client = client
                .redirect(reqwest::redirect::Policy::none())
                .danger_accept_invalid_certs(form.skip_ssl_verification)
                .danger_accept_invalid_hostnames(form.skip_ssl_verification);
            (form.head, form.tail)
        }
        None => Default::default(),
    };
    let client = client.build()?;
    let total_len = head.len() as u64 + body_len + tail.len() as u64;
    let body = std::io::Cursor::new(head)
        .chain(file.take(body_len))
        .chain(std::io::Cursor::new(tail));
    let mut request = match method.to_uppercase().as_str() {
        "POST" => client.post(url),
        "PUT" => client.put(url),
        _ => return Err(Error::ContentLength("Invalid HTTP method".into())),
    };

    request = request
        .header(reqwest::header::CONTENT_LENGTH, total_len)
        .body(file_to_body(on_progress.clone(), body, total_len));

    for (key, value) in headers {
        request = request.header(&key, value);
    }

    let response = request.send().await?;
    if response.status().is_success() {
        response.text().await.map_err(Into::into)
    } else {
        Err(Error::HttpErrorCode(
            response.status().as_u16(),
            response.text().await.unwrap_or_default(),
        ))
    }
}

fn file_to_body(
    channel: Channel<ProgressPayload>,
    file: impl tokio::io::AsyncRead + Send + Sync + 'static,
    file_len: u64,
) -> reqwest::Body {
    let stream = FramedRead::new(file, BytesCodec::new()).map_ok(|r| r.freeze());

    let mut stats = TransferStats::default();
    reqwest::Body::wrap_stream(ReadProgressStream::new(
        stream,
        Box::new(move |progress_chunk, _progress_total| {
            stats.record_chunk_transfer(progress_chunk as usize);
            let _ = channel.send(ProgressPayload {
                progress: stats.total_transferred,
                total: file_len,
                transfer_speed: stats.transfer_speed,
            });
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::{
        download_to_path, has_disallowed_components, is_within_app_storage, is_within_data_dir,
        redirected_headers, resolve_path, resolve_request, send, upload_from_path,
    };
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("readest-download-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl std::ops::Deref for TestDir {
        type Target = Path;
        fn deref(&self) -> &Self::Target {
            &self.0
        }
    }

    impl AsRef<Path> for TestDir {
        fn as_ref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn finish_fixture<T>(mut task: tokio::task::JoinHandle<T>) -> T {
        match tokio::time::timeout(std::time::Duration::from_secs(5), &mut task).await {
            Ok(result) => result.unwrap(),
            Err(_) => {
                task.abort();
                panic!("HTTP fixture did not finish within five seconds");
            }
        }
    }

    async fn read_request(stream: &mut (impl tokio::io::AsyncRead + Unpin)) -> String {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let mut bytes = Vec::new();
            let mut chunk = [0; 1024];
            while !bytes.windows(4).any(|w| w == b"\r\n\r\n") {
                let count = stream.read(&mut chunk).await.unwrap();
                assert!(count > 0, "request ended before its headers");
                bytes.extend_from_slice(&chunk[..count]);
                assert!(
                    bytes.len() <= 16 * 1024,
                    "fixture request headers are too large"
                );
            }
            String::from_utf8(bytes).unwrap().to_lowercase()
        })
        .await
        .expect("HTTP fixture request headers timed out")
    }

    #[test]
    fn data_dir_authorizes_custom_library_locations() {
        // Custom data locations always keep their files beneath a `Readest`
        // folder (#6383): iCloud Drive, Android shared storage, portable Windows.
        for path in [
            "/Users/x/Library/Mobile Documents/com~apple~CloudDocs/Resources/Readest/Readest/Books/h/book.epub",
            "/storage/emulated/0/Books/Readest/Readest/Books/h/book.epub",
            "/Users/x/Apps/Readest-portable/Readest/Books/h/book.epub",
            "/Users/x/Readest",
        ] {
            assert!(is_within_data_dir(Path::new(path)), "{path}");
        }
        for path in [
            "/Users/x/Library/LaunchAgents/Readest-agent.plist",
            "/Users/x/Apps/Readest-portable/secrets.txt",
            "/Users/x/.ssh/id_rsa",
        ] {
            assert!(!is_within_data_dir(Path::new(path)), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn data_dir_does_not_authorize_escapes_from_a_readest_folder() {
        let temp = std::env::temp_dir().join(format!("readest-data-dir-{}", std::process::id()));
        let data = temp.join("Readest");
        let secret = temp.join("secret");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&secret).unwrap();
        std::fs::write(secret.join("key"), b"secret").unwrap();
        std::os::unix::fs::symlink(&secret, data.join("escape")).unwrap();
        let allowed = |path: &Path| {
            resolve_request(path.to_str().unwrap()).is_ok_and(|p| is_within_data_dir(&p))
        };
        // `..` is refused before resolution, existing or not.
        assert!(!allowed(&data.join("../secret/key")));
        assert!(!allowed(&data.join("Books/../../secret/key")));
        // A symlink is judged by where it lands, for reads and new downloads.
        assert!(!allowed(&data.join("escape/key")));
        assert!(!allowed(&data.join("escape/new/file.epub")));
        assert!(allowed(&data.join("Books/new.epub")));
        std::fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn app_storage_does_not_authorize_brand_names_in_foreign_paths() {
        let roots = [PathBuf::from(
            "/Users/victim/Library/Application Support/com.bilingify.readest",
        )];
        for path in [
            "/Users/victim/Library/LaunchAgents/Readest-agent.plist",
            "/Users/victim/Documents/com.bilingify.readest-secrets.txt",
            "/Users/victim/Library/Application Support/com.bilingify.readest-other/file",
        ] {
            assert!(!is_within_app_storage(Path::new(path), &roots));
        }
        assert!(is_within_app_storage(
            Path::new("/Users/victim/Library/Application Support/com.bilingify.readest/Readest/Books/book.epub"),
            &roots,
        ));
    }

    #[cfg(unix)]
    #[test]
    fn resolves_symlinks_before_authorizing_new_downloads() {
        let temp = std::env::temp_dir().join(format!("readest-path-scope-{}", std::process::id()));
        let app = temp.join("app");
        let outside = temp.join("outside");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, app.join("escape")).unwrap();
        let roots = [std::fs::canonicalize(&app).unwrap()];
        let target = resolve_path(&app.join("escape/new/file.epub")).unwrap();
        assert!(!is_within_app_storage(&target, &roots));
        assert!(is_within_app_storage(
            &resolve_path(&app.join("Books/new.epub")).unwrap(),
            &roots
        ));
        std::os::unix::fs::symlink(temp.join("missing"), app.join("dangling")).unwrap();
        assert!(resolve_path(&app.join("dangling/file.epub")).is_err());
        std::fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn rejects_relative_and_traversal_paths() {
        // Relative paths can't be reasoned about against an absolute scope.
        assert!(has_disallowed_components("relative/file.epub"));
        assert!(has_disallowed_components("file.epub"));
        // `..` traversal, whether the path is relative or absolute.
        assert!(has_disallowed_components("foo/../bar"));
        assert!(has_disallowed_components(
            "/home/user/Readest/../../.ssh/id_rsa"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn accepts_plain_absolute_paths() {
        assert!(!has_disallowed_components(
            "/Users/x/Library/Caches/app/book.epub"
        ));
        assert!(!has_disallowed_components("/Users/x/Readest/Books/h.epub"));
    }

    #[cfg(windows)]
    #[test]
    fn accepts_plain_absolute_paths_windows() {
        assert!(!has_disallowed_components(
            "C:\\Users\\x\\AppData\\Roaming\\Readest\\Books\\h.epub"
        ));
    }

    /// Serves one response per connection on 127.0.0.1 and returns the
    /// requests it received, lowercased.
    async fn serve(
        responses: impl FnOnce(u16) -> Vec<String> + Send + 'static,
    ) -> (u16, tokio::task::JoinHandle<Vec<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for response in responses(port) {
                let (mut stream, _) =
                    tokio::time::timeout(std::time::Duration::from_secs(5), listener.accept())
                        .await
                        .expect("HTTP fixture connection timed out")
                        .unwrap();
                requests.push(read_request(&mut stream).await);
                stream.write_all(response.as_bytes()).await.unwrap();
            }
            requests
        });
        (port, server)
    }

    fn redirect(status: &str, location: &str) -> String {
        format!("HTTP/1.1 {status}\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    }

    const BOOK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbook";

    const RANGE_PROBE: &str = "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes 0-0/4\r\nContent-Length: 1\r\nConnection: close\r\n\r\nb";
    const BOOK_RANGE: &str = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-3/4\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbook";

    #[tokio::test]
    async fn fallback_rejects_a_partial_response_but_accepts_a_full_book() {
        for partial in [true, false] {
            let dir = TestDir::new();
            let path = dir.join("book.epub");
            std::fs::write(&path, b"existing book").unwrap();
            let (port, server) = serve(move |_| {
                vec![
                    BOOK.into(),
                    if partial {
                        BOOK_RANGE.into()
                    } else {
                        BOOK.into()
                    },
                ]
            })
            .await;
            let result = download_to_path(
                &format!("http://127.0.0.1:{port}/book"),
                &path,
                HashMap::new(),
                None,
                None,
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
            )
            .await;
            finish_fixture(server).await;
            let bytes = std::fs::read(&path).unwrap();
            assert_eq!(
                result.is_err(),
                partial,
                "a full GET must not publish partial content"
            );
            assert_eq!(
                bytes,
                if partial {
                    b"existing book".as_slice()
                } else {
                    b"book".as_slice()
                }
            );
        }
    }

    #[tokio::test]
    async fn range_units_are_case_insensitive() {
        for mixed_probe in [false, true] {
            let dir = TestDir::new();
            let path = dir.join("book.epub");
            let (port, server) = serve(move |_| {
                vec![
                    if mixed_probe {
                        RANGE_PROBE.replace("bytes 0-0", "Bytes 0-0")
                    } else {
                        RANGE_PROBE.into()
                    },
                    BOOK_RANGE.replace("bytes 0-3", "Bytes 0-3"),
                ]
            })
            .await;
            let result = download_to_path(
                &format!("http://127.0.0.1:{port}/book"),
                &path,
                HashMap::new(),
                None,
                None,
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
            )
            .await;
            let requests = finish_fixture(server).await;
            assert!(
                result.is_ok(),
                "equivalent range units must be accepted: {result:?}"
            );
            assert!(
                requests[1].contains("range: bytes=0-3"),
                "valid probe must use multipart"
            );
        }
    }

    #[tokio::test]
    async fn directory_destinations_are_rejected_before_requesting_data() {
        let dir = TestDir::new();
        let result = download_to_path(
            "http://127.0.0.1:9/book",
            &dir,
            HashMap::new(),
            None,
            None,
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await;
        assert!(
            matches!(&result, Err(super::Error::Io(e)) if e.kind() == std::io::ErrorKind::IsADirectory),
            "directory must be rejected before any network request: {result:?}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn replacement_preserves_existing_unix_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        std::fs::write(&path, b"existing book").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let (port, server) = serve(|_| vec![BOOK.into()]).await;
        download_to_path(
            &format!("http://127.0.0.1:{port}/book"),
            &path,
            HashMap::new(),
            None,
            Some(true),
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        finish_fixture(server).await;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            mode, 0o600,
            "replacement must not widen the book's permissions"
        );
    }

    #[tokio::test]
    async fn a_late_range_failure_discards_earlier_staged_parts() {
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        std::fs::write(&path, b"existing book").unwrap();
        let written = std::sync::Arc::new(tokio::sync::Notify::new());
        let notified = written.clone();
        let staging_dir = dir.to_path_buf();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut tasks = Vec::new();
            for _ in 0..3 {
                let (mut stream, _) =
                    tokio::time::timeout(std::time::Duration::from_secs(5), listener.accept())
                        .await
                        .unwrap()
                        .unwrap();
                let written = written.clone();
                let staging_dir = staging_dir.clone();
                tasks.push(tokio::spawn(async move {
                    let request = read_request(&mut stream).await;
                    let (range, body) = if request.contains("range: bytes=0-0\r\n") {
                        ("0-0", vec![b'a'])
                    } else if request.contains("range: bytes=0-1048575\r\n") {
                        ("0-1048575", vec![b'a'; 1024 * 1024])
                    } else if request.contains("range: bytes=1048576-1048579\r\n") {
                        tokio::time::timeout(std::time::Duration::from_secs(5), written.notified())
                            .await.expect("first part must reach staging before the failure");
                        let staging = std::fs::read_dir(staging_dir).unwrap()
                            .map(|entry| entry.unwrap())
                            .find(|entry| entry.file_name().to_string_lossy().starts_with(".readest-download-"))
                            .expect("download must have a staging file").path();
                        tokio::time::timeout(std::time::Duration::from_secs(5), async {
                            loop {
                                let bytes = tokio::fs::read(&staging).await.unwrap();
                                if bytes.get(..1024 * 1024).is_some_and(|part| part.iter().all(|b| *b == b'a')) {
                                    break;
                                }
                                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                            }
                        }).await.expect("first part must be readable before the short response");
                        ("1048576-1048579", b"ab".to_vec())
                    } else {
                        panic!("unexpected range request");
                    };
                    let header = format!("HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {range}/1048580\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    stream.write_all(header.as_bytes()).await.unwrap();
                    stream.write_all(&body).await.unwrap();
                }));
            }
            for task in tasks {
                finish_fixture(task).await;
            }
        });
        let result = download_to_path(
            &format!("http://127.0.0.1:{port}/book"),
            &path,
            HashMap::new(),
            None,
            None,
            None,
            tauri::ipc::Channel::new(move |_| {
                notified.notify_one();
                Ok(())
            }),
        )
        .await;
        finish_fixture(server).await;
        assert!(
            matches!(result, Err(super::Error::ContentLength(message))
            if message == "download response has an unexpected byte length"),
            "the late part must fail the byte-length check"
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"existing book");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn failed_ranges_reject_and_preserve_an_existing_book() {
        for response in [
            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            // A server which ignores Range must not be written at a part offset.
            BOOK,
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 1-4/5\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbook",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-3/4\r\nContent-Length: 2\r\nConnection: close\r\n\r\nbo",
            // A broken stream after successful response headers.
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-3/4\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbo",
        ] {
            let dir = TestDir::new();
            let path = dir.join("book.epub");
            std::fs::write(&path, b"existing book").unwrap();
            let response = response.to_string();
            let (port, server) = serve(move |_| vec![RANGE_PROBE.into(), response]).await;
            let result = download_to_path(
                &format!("http://127.0.0.1:{port}/book"),
                &path,
                HashMap::new(),
                None,
                None,
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
            )
            .await;
            finish_fixture(server).await;
            let bytes = std::fs::read(&path).unwrap();
            let entries = std::fs::read_dir(&dir).unwrap().count();
            assert!(result.is_err(), "a failed or invalid range must reject: {result:?}");
            assert_eq!(bytes, b"existing book", "failed download must preserve the old book");
            assert_eq!(entries, 1, "failed download must remove its temporary file");
        }
    }

    #[tokio::test]
    async fn failed_single_stream_preserves_an_existing_book() {
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        std::fs::write(&path, b"existing book").unwrap();
        let (port, server) = serve(|_| {
            vec!["HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbo".into()]
        })
        .await;
        let result = download_to_path(
            &format!("http://127.0.0.1:{port}/book"),
            &path,
            HashMap::new(),
            None,
            Some(true),
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await;
        finish_fixture(server).await;
        let bytes = std::fs::read(&path).unwrap();
        let entries = std::fs::read_dir(&dir).unwrap().count();
        assert!(result.is_err());
        assert_eq!(
            bytes, b"existing book",
            "failed stream must preserve the old book"
        );
        assert_eq!(entries, 1, "failed stream must remove its temporary file");
    }

    /// Downloads from a server that sends `response` and then goes silent
    /// with the connection still open, and returns the download's error.
    async fn download_from_a_stalled_server(response: &'static [u8], single: bool) -> super::Error {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_request(&mut stream).await;
            stream.write_all(response).await.unwrap();
            std::future::pending::<()>().await;
        });
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        let url = format!("http://127.0.0.1:{port}/book");
        let download = download_to_path(
            &url,
            &path,
            HashMap::new(),
            None,
            Some(single),
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        );
        let result = tokio::time::timeout(std::time::Duration::from_secs(10), download).await;
        server.abort();
        let entries = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(entries, 0, "a stalled download must leave nothing behind");
        result
            .expect("a stalled download must fail instead of waiting forever")
            .unwrap_err()
    }

    #[tokio::test]
    async fn a_server_that_withholds_headers_fails_the_download() {
        // The range probe every download starts with: "0 MB of 0 MB" forever.
        let error = download_from_a_stalled_server(b"", false).await;
        assert!(
            matches!(&error, super::Error::Request(e) if e.is_timeout()),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn a_body_that_stops_mid_transfer_fails_the_download() {
        let error = download_from_a_stalled_server(
            b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc",
            true,
        )
        .await;
        assert!(
            matches!(&error, super::Error::Request(e) if e.is_timeout()),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn a_cancel_that_comes_before_its_download_still_counts() {
        super::cancel_download(9);
        let download = super::cancellable(9, std::future::pending::<super::Result<()>>());
        let result = tokio::time::timeout(std::time::Duration::from_secs(1), download).await;
        assert!(
            matches!(result, Ok(Err(super::Error::Cancelled))),
            "{result:?}"
        );
        assert!(!super::DOWNLOADS.lock().unwrap().contains_key(&9));
    }

    #[tokio::test]
    async fn a_cancelled_download_closes_its_connection_and_leaves_nothing_behind() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (started, has_started) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_request(&mut stream).await;
            let head = b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc";
            stream.write_all(head).await.unwrap();
            started.send(()).unwrap();
            // Ends when the client hangs up.
            stream.read(&mut [0; 1]).await.unwrap_or(0)
        });
        let dir = TestDir::new();
        let path = dir.join("track.m4b");
        let url = format!("http://127.0.0.1:{port}/track");
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let download =
            download_to_path(&url, &path, HashMap::new(), None, Some(true), None, channel);
        let cancel = async {
            has_started.await.unwrap();
            super::cancel_download(8); // another one
            super::cancel_download(7);
        };
        let (result, _) = tokio::join!(super::cancellable(7, download), cancel);
        assert!(matches!(result, Err(super::Error::Cancelled)), "{result:?}");
        assert_eq!(finish_fixture(server).await, 0);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        assert!(!super::DOWNLOADS.lock().unwrap().contains_key(&7));
    }

    #[tokio::test]
    async fn complete_download_replaces_the_book_without_temporary_files() {
        for single in [false, true] {
            let dir = TestDir::new();
            let path = dir.join("book.epub");
            std::fs::write(&path, b"existing book").unwrap();
            let (port, server) = serve(move |_| {
                if single {
                    vec![BOOK.into()]
                } else {
                    vec![RANGE_PROBE.into(), BOOK_RANGE.into()]
                }
            })
            .await;
            let result = download_to_path(
                &format!("http://127.0.0.1:{port}/book"),
                &path,
                HashMap::new(),
                None,
                Some(single),
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
            )
            .await;
            finish_fixture(server).await;
            let bytes = std::fs::read(&path).unwrap();
            let entries = std::fs::read_dir(&dir).unwrap().count();
            assert!(result.is_ok(), "{result:?}");
            assert_eq!(bytes, b"book");
            assert_eq!(
                entries, 1,
                "completed download must leave only the final book"
            );
        }
    }

    #[tokio::test]
    async fn multipart_download_writes_each_range_at_its_offset() {
        let expected: Vec<u8> = (0..1024 * 1024 + 17).map(|i| (i % 251) as u8).collect();
        let response_bytes = expected.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            // One probe plus two concurrent parts; respond to their requested
            // offsets rather than assuming which part connects first.
            for _ in 0..3 {
                let (mut stream, _) =
                    tokio::time::timeout(std::time::Duration::from_secs(5), listener.accept())
                        .await
                        .expect("HTTP fixture connection timed out")
                        .unwrap();
                let request = read_request(&mut stream).await;
                let range = request
                    .lines()
                    .find_map(|line| line.strip_prefix("range: bytes="))
                    .unwrap();
                let (start, end) = range.split_once('-').unwrap();
                let start: usize = start.parse().unwrap();
                let end: usize = end.parse().unwrap();
                let header = format!(
                    "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    response_bytes.len(),
                    end - start + 1,
                );
                stream.write_all(header.as_bytes()).await.unwrap();
                stream
                    .write_all(&response_bytes[start..=end])
                    .await
                    .unwrap();
            }
        });
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        download_to_path(
            &format!("http://127.0.0.1:{port}/book"),
            &path,
            HashMap::new(),
            None,
            None,
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        finish_fixture(server).await;
        let bytes = std::fs::read(&path).unwrap();
        let entries = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(
            bytes, expected,
            "all multipart bytes must reach the final file"
        );
        assert_eq!(entries, 1);
    }

    /// The download's relaxed and verified clients, told apart by user agent,
    /// with books.example.org and cdn.example.org both on the test server.
    fn clients(port: u16) -> (reqwest::Client, reqwest::Client) {
        let client = |agent: &str| {
            reqwest::Client::builder()
                .resolve("books.example.org", ([127, 0, 0, 1], port).into())
                .resolve("cdn.example.org", ([127, 0, 0, 1], port).into())
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .user_agent(agent)
                .build()
                .unwrap()
        };
        (client("relaxed"), client("verified"))
    }

    #[tokio::test]
    async fn relaxed_download_verifies_a_redirect_to_another_origin() {
        let (port, server) = serve(|port| {
            vec![
                redirect("302 Found", "/moved"),
                redirect("302 Found", &format!("http://cdn.example.org:{port}/book")),
                BOOK.to_string(),
            ]
        })
        .await;
        let url = format!("http://books.example.org:{port}/get");
        let (relaxed, verified) = clients(port);
        let headers = HashMap::from([
            ("Authorization".to_string(), "Basic dTpw".to_string()),
            ("X-Device".to_string(), "reader".to_string()),
            ("Range".to_string(), "bytes=0-0".to_string()),
        ]);

        let response = send(&relaxed, &verified, &url, None, &headers)
            .await
            .unwrap();

        assert_eq!(response.text().await.unwrap(), "book");
        let requests = finish_fixture(server).await;
        assert!(
            requests[0].starts_with("get /get ") && requests[0].contains("user-agent: relaxed")
        );
        assert!(
            requests[1].starts_with("get /moved ") && requests[1].contains("user-agent: relaxed")
        );
        assert!(requests[2].starts_with("get /book "));
        assert!(
            requests[2].contains("user-agent: verified"),
            "{}",
            requests[2]
        );
        assert!(!requests[2].contains("authorization:"));
        // A server's custom header can be a secret, so another host doesn't get it.
        assert!(!requests[2].contains("x-device"), "{}", requests[2]);
        assert!(requests[2].contains("range: bytes=0-0"));
    }

    #[tokio::test]
    async fn verified_download_keeps_custom_headers_from_another_origin() {
        let (port, server) = serve(|port| {
            vec![
                redirect("302 Found", "/moved"),
                redirect("302 Found", &format!("http://cdn.example.org:{port}/book")),
                BOOK.to_string(),
            ]
        })
        .await;
        let url = format!("http://books.example.org:{port}/get");
        let (client, _) = clients(port);
        let headers = HashMap::from([("X-Api-Key".to_string(), "secret".to_string())]);

        let response = send(&client, &client, &url, None, &headers).await.unwrap();

        assert_eq!(response.text().await.unwrap(), "book");
        let requests = finish_fixture(server).await;
        assert!(requests[0].contains("x-api-key: secret"));
        assert!(requests[1].contains("x-api-key: secret"));
        assert!(!requests[2].contains("x-api-key"), "{}", requests[2]);
    }

    #[tokio::test]
    async fn download_keeps_custom_headers_from_another_origin() {
        let (cdn_port, cdn) = serve(|_| vec![BOOK.to_string()]).await;
        let (port, server) = serve(move |_| {
            let book = format!("http://127.0.0.1:{cdn_port}/book");
            vec![redirect("302 Found", &book)]
        })
        .await;
        let dir = TestDir::new();
        let path = dir.join("book.epub");

        download_to_path(
            &format!("http://127.0.0.1:{port}/get"),
            &path,
            HashMap::from([("X-Api-Key".to_string(), "secret".to_string())]),
            None,
            Some(true),
            None,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), b"book");
        assert!(finish_fixture(server).await[0].contains("x-api-key: secret"));
        let requests = finish_fixture(cdn).await;
        assert!(!requests[0].contains("x-api-key"), "{}", requests[0]);
    }

    #[test]
    fn a_redirect_keeps_custom_headers_only_on_the_same_server() {
        let kept = |from: &str, to: &str| {
            let headers = HashMap::from(
                ["Authorization", "X-Api-Key", "Accept"].map(|k| (k.to_string(), "v".to_string())),
            );
            let url = |s: &str| reqwest::Url::parse(s).unwrap();
            let mut names: Vec<String> = redirected_headers(&headers, &url(from), &url(to))
                .into_keys()
                .collect();
            names.sort();
            names
        };
        assert_eq!(
            kept("https://a.org/x", "https://a.org/y"),
            ["Accept", "Authorization", "X-Api-Key"]
        );
        assert_eq!(
            kept("http://a.org:5000/x", "https://a.org:5001/x"),
            ["Accept", "X-Api-Key"]
        );
        for to in ["https://b.org/x", "https://a.org:8443/x", "http://a.org/x"] {
            assert_eq!(kept("https://a.org/x", to), ["Accept"], "{to}");
        }
    }

    #[tokio::test]
    async fn relaxed_download_keeps_a_post_turned_get_across_origins() {
        let (port, server) = serve(|port| {
            vec![
                redirect("303 See Other", "/done"),
                redirect(
                    "307 Temporary Redirect",
                    &format!("http://cdn.example.org:{port}/book"),
                ),
                BOOK.to_string(),
            ]
        })
        .await;
        let url = format!("http://books.example.org:{port}/export");
        let (relaxed, verified) = clients(port);
        let body = "{\"token\":\"secret\"}".to_string();

        let response = send(&relaxed, &verified, &url, Some(&body), &HashMap::new())
            .await
            .unwrap();

        assert_eq!(response.text().await.unwrap(), "book");
        let requests = finish_fixture(server).await;
        assert!(requests[0].starts_with("post /export "));
        assert!(requests[1].starts_with("get /done "));
        assert!(requests[2].starts_with("get /book "), "{}", requests[2]);
        assert!(!requests[2].contains("secret"));
    }

    /// Accepts one upload on 127.0.0.1, answers 200 and returns the body.
    async fn receive_upload() -> (u16, tokio::task::JoinHandle<Vec<u8>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let mut chunk = [0; 1024];
            let (body_start, body_len) = loop {
                let count = stream.read(&mut chunk).await.unwrap();
                assert!(count > 0, "request ended before its headers");
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
                    let len = head
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length: "))
                        .expect("an upload names its length")
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                    break (end + 4, len);
                }
            };
            while bytes.len() < body_start + body_len {
                let count = stream.read(&mut chunk).await.unwrap();
                assert!(count > 0, "request ended before its body");
                bytes.extend_from_slice(&chunk[..count]);
            }
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
                .await
                .unwrap();
            bytes.split_off(body_start)
        });
        (port, server)
    }

    #[tokio::test]
    async fn uploads_the_whole_file_or_only_the_requested_range() {
        let dir = TestDir::new();
        let path = dir.join("book.pdf");
        std::fs::write(&path, b"0123456789").unwrap();
        let cases: [(Option<u64>, Option<u64>, &[u8]); 3] = [
            (None, None, b"0123456789"),
            (Some(3), Some(4), b"3456"),
            // The last part of a session is whatever is left.
            (Some(8), Some(4), b"89"),
        ];
        for (offset, length, expected) in cases {
            let (port, server) = receive_upload().await;
            let url = format!("http://127.0.0.1:{port}/upload");
            let reply = upload_from_path(
                &url,
                &path,
                "POST",
                HashMap::new(),
                offset,
                length,
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
            )
            .await
            .unwrap();
            assert_eq!(reply, "{}");
            assert_eq!(
                finish_fixture(server).await,
                expected,
                "{offset:?} {length:?}"
            );
        }
    }

    #[tokio::test]
    async fn uploads_a_file_inside_a_form() {
        let dir = TestDir::new();
        let path = dir.join("book.epub");
        std::fs::write(&path, b"book").unwrap();
        let (port, server) = receive_upload().await;
        let form = serde_json::from_str(
            r#"{ "head": "--b\r\n\r\n", "tail": "\r\n--b--", "skipSslVerification": false }"#,
        )
        .unwrap();
        upload_from_path(
            &format!("http://127.0.0.1:{port}/upload"),
            &path,
            "POST",
            HashMap::new(),
            None,
            None,
            Some(form),
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        assert_eq!(finish_fixture(server).await, b"--b\r\n\r\nbook\r\n--b--");
    }
}
