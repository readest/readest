//! NeuTTS Mini 1 (https://github.com/neuphonic/neutts): Read Aloud voices that
//! run on this device.
//!
//! The model and Neuphonic's prebuilt engine aren't part of the app: the reader
//! downloads them from Readest's CDN (scripts/build-neutts-packages.sh puts
//! them there) into `<app local data>/neutts`. The engine is loaded at run time
//! and only when it is, byte for byte, the one pinned here.
//!
//! The stores don't let a phone's app download code. There the engine is part of
//! the app, in the builds that ran scripts/fetch-neutts-android.sh or
//! scripts/fetch-neutts-ios.sh, and only the rest is downloaded. A build without it doesn't offer the voices.

use std::collections::HashMap;
use std::env::consts::ARCH;
use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::ptr::{null_mut, NonNull};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use libloading::Library;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, Runtime};
use tokio::io::AsyncWriteExt;

const VERSION: &str = "2.0.1";
const CDN: &str = "https://cdn.readest.com/neutts/2.0.1";
/// Written last, so a folder without it is an unfinished download.
const INSTALLED: &str = "installed";
const BACKBONE: &str = "neutts-backbone-q8_0.gguf";
const DECODER: &str = "neutts-decoder-q8_0.gguf";
const SAMPLE_RATE: u32 = 24_000;
/// The pause where a sentence too long for one request was cut.
const CUT_PAUSE_SECONDS: f64 = 0.15;

struct Asset {
    name: &'static str,
    size: u64,
    sha256: &'static str,
}

const MODEL: [Asset; 2] = [
    Asset {
        name: BACKBONE,
        size: 54_083_840,
        sha256: "03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119",
    },
    Asset {
        name: DECODER,
        size: 24_452_704,
        sha256: "3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d",
    },
];

/// The engine for one kind of device: a zip with its library, the text data it
/// reads and the voices.
struct Engine {
    package: Asset,
    library: &'static str,
    /// None where the library isn't in the package but in the app.
    library_sha256: Option<&'static str>,
}

impl Engine {
    fn library_path(&self, dir: &Path) -> Result<PathBuf, String> {
        let Some(sha256) = self.library_sha256 else {
            // By its name alone, the system looks for it in the app.
            return Ok(self.library.into());
        };
        let path = dir.join(self.library);
        if !has_sha256(&path, sha256) {
            return Err("the NeuTTS engine is missing or damaged".into());
        }
        Ok(path)
    }

    /// False in an app built without the library it should have.
    fn is_there(&self) -> bool {
        self.library_sha256.is_some() || Api::load(Path::new(""), self).is_ok()
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "linux-x86_64.zip",
        size: 11_074_773,
        sha256: "90209f52d9d1008e6eb308946ac9467078a080cf332200fd7093553fe9c69534",
    },
    library: "libneutts.so",
    library_sha256: Some("77d0268cf751a00cf4612d51ce73e49caa051aae1966e59ebb1c1919602628a9"),
});
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "linux-aarch64.zip",
        size: 10_769_529,
        sha256: "d42a17e0a1fc3a52b8ca73a094d92748f2135a6365b709b90e54f7e1a871d8d6",
    },
    library: "libneutts.so",
    library_sha256: Some("8d4df9ff200fb84d7482dba89400afd357f92ae13c08f66d99aa6caa479883c9"),
});
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "windows-x86_64.zip",
        size: 10_574_502,
        sha256: "4ede200cca1a03d1b38cbe0e1ddfd28f2f142b9dfcf014f39cda4bae0f0e2954",
    },
    library: "neutts.dll",
    library_sha256: Some("33a324e76351ba5c9cb02845c2e643258ffbb0b50cb2caed4291dc997ed0d7bd"),
});
// Signed by Readest (see scripts/build-neutts-packages.sh).
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "macos-aarch64.zip",
        size: 9_854_751,
        sha256: "81ab2c2e818eb6ddfb4b11d2e92128ffc2e82ad10c5f24a72de54495264c8db6",
    },
    library: "libneutts.dylib",
    library_sha256: Some("0055e52f1514733debfec22691b589c65f88e2caa4c418fda27c8032637a1dc1"),
});
// Neuphonic has none for Intel Macs: built from their source, and signed.
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "macos-x86_64.zip",
        size: 10_139_701,
        sha256: "f6e287bb6cc73dacbf6d99d22afc6011db4d53ad320d316432521d555d33f0d8",
    },
    library: "libneutts.dylib",
    library_sha256: Some("60bff5625f79a14493376039c219678b9654bc1277f75c4c0637938a81996de2"),
});
// The library, compiled from Neuphonic's source, is part of the app.
#[cfg(mobile)]
const ENGINE: Option<Engine> = Some(Engine {
    package: Asset {
        name: "data.zip",
        size: 6_763_863,
        sha256: "4125f60d3e3d8cfad7a75fce5263736b9ce18ec798588e59e99dbe83f7f6d286",
    },
    #[cfg(target_os = "android")]
    library: "libneutts.so",
    #[cfg(target_os = "ios")]
    library: "@rpath/NeuTTS.framework/NeuTTS",
    library_sha256: None,
});
/// There is no engine for the others.
#[cfg(not(any(
    mobile,
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
)))]
const ENGINE: Option<Engine> = None;

/// Loading the engine on a processor without these ends the app.
fn cpu_can_run() -> bool {
    #[cfg(target_arch = "x86_64")]
    return is_x86_feature_detected!("avx2")
        && is_x86_feature_detected!("fma")
        && is_x86_feature_detected!("f16c");
    #[cfg(all(target_arch = "aarch64", target_os = "linux"))]
    return std::arch::is_aarch64_feature_detected!("dotprod")
        && std::arch::is_aarch64_feature_detected!("fp16");
    #[allow(unreachable_code)]
    true
}

fn engine() -> Option<Engine> {
    // macOS sets it for a sandboxed app.
    engine_for(std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some())
}

/// None in the Mac App Store's app, the sandboxed one: Apple doesn't let it
/// download code.
fn engine_for(sandboxed: bool) -> Option<Engine> {
    ENGINE.filter(|engine| cpu_can_run() && !sandboxed && engine.is_there())
}

fn neutts_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    // What Android doesn't back up: a backup may take 25 MB at most.
    #[cfg(target_os = "android")]
    let data = data.join("no_backup");
    Ok(data.join("neutts"))
}

/// What the file `INSTALLED` says. With the processor: moving to a new Mac
/// can bring an Intel engine to Apple silicon.
fn installed_for(arch: &str) -> String {
    format!("{VERSION} {arch}")
}

fn is_installed(dir: &Path) -> bool {
    fs::read_to_string(dir.join(INSTALLED)).is_ok_and(|text| text == installed_for(ARCH))
}

fn hex(digest: impl AsRef<[u8]>) -> String {
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn has_sha256(path: &Path, sha256: &str) -> bool {
    let mut hasher = Sha256::new();
    fs::File::open(path).is_ok_and(|mut file| std::io::copy(&mut file, &mut hasher).is_ok())
        && hex(hasher.finalize()) == sha256
}

// ── Download and delete ──────────────────────────────────────────────

#[derive(Serialize)]
pub struct NeuTTSStatus {
    /// Whether there is an engine for this device.
    supported: bool,
    installed: bool,
    /// Bytes to download.
    size: u64,
}

#[tauri::command]
pub fn neutts_status<R: Runtime>(app: AppHandle<R>) -> Result<NeuTTSStatus, String> {
    let engine = engine();
    let dir = neutts_dir(&app)?;
    if let Ok(_installing) = INSTALLING.try_lock() {
        delete_leftovers(&dir);
    }
    Ok(NeuTTSStatus {
        installed: engine.is_some() && is_installed(&dir),
        size: engine.as_ref().map_or(0, download_size),
        supported: engine.is_some(),
    })
}

fn download_size(engine: &Engine) -> u64 {
    MODEL.iter().map(|a| a.size).sum::<u64>() + engine.package.size
}

/// Downloads what is missing and reports the percentage done. `id` cancels it
/// (`cancel_download`); the files finished by then are kept for the next try.
#[tauri::command]
pub async fn neutts_install<R: Runtime>(
    app: AppHandle<R>,
    id: u32,
    on_progress: Channel<u64>,
) -> Result<(), String> {
    let engine = engine().ok_or("no NeuTTS engine for this device")?;
    let dir = neutts_dir(&app)?;
    let install = async { Ok(install(CDN, &dir, &engine, |p| drop(on_progress.send(p))).await) };
    crate::transfer_file::cancellable(id, install)
        .await
        .map_err(|e| e.to_string())?
}

// A second window's download waits, then finds the files there.
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn install(
    cdn: &str,
    dir: &Path,
    engine: &Engine,
    on_progress: impl Fn(u64),
) -> Result<(), String> {
    let _installing = INSTALLING.lock().await;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "ios")]
    keep_out_of_backup(dir)?;
    let total = download_size(engine);
    let mut done = 0;
    for asset in MODEL.iter().chain([&engine.package]) {
        let path = dir.join(asset.name);
        if !has_sha256(&path, asset.sha256) {
            download(cdn, asset, &path, |bytes| {
                on_progress((done + bytes) * 100 / total)
            })
            .await?;
        }
        done += asset.size;
        on_progress(done * 100 / total);
    }
    let package = dir.join(engine.package.name);
    unpack(&package, dir)?;
    fs::write(dir.join(INSTALLED), installed_for(ARCH)).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(package);
    Ok(())
}

/// Apple asks it of files that can be downloaded again.
#[cfg(target_os = "ios")]
fn keep_out_of_backup(dir: &Path) -> Result<(), String> {
    use objc2_foundation::{NSNumber, NSString, NSURLIsExcludedFromBackupKey, NSURL};
    let path = NSString::from_str(&dir.to_string_lossy());
    let url = NSURL::fileURLWithPath_isDirectory(&path, true);
    // SAFETY: the key takes a boolean number.
    unsafe {
        url.setResourceValue_forKey_error(
            Some(&NSNumber::new_bool(true)),
            NSURLIsExcludedFromBackupKey,
        )
    }
    .map_err(|e| e.to_string())
}

async fn download(
    cdn: &str,
    asset: &Asset,
    path: &Path,
    on_bytes: impl Fn(u64),
) -> Result<(), String> {
    // Removes the partial file when this fails or is cancelled.
    let part = crate::transfer_file::DownloadTempFile(path.with_extension("part"));
    let mut response = crate::transfer_file::download_client()
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("{cdn}/{}", asset.name))
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|e| e.to_string())?;
    let mut file = tokio::fs::File::create(&part.0)
        .await
        .map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut received = 0;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        on_bytes(received);
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    if hex(hasher.finalize()) != asset.sha256 {
        return Err(format!("{} is not the expected file", asset.name));
    }
    fs::rename(&part.0, path).map_err(|e| e.to_string())
}

fn unpack(package: &Path, dir: &Path) -> Result<(), String> {
    let file = fs::File::open(package).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.enclosed_name().ok_or("unsafe path in the package")?;
        if entry.is_dir() {
            continue;
        }
        let mut data = Vec::new();
        entry.read_to_end(&mut data).map_err(|e| e.to_string())?;
        let target = dir.join(name);
        // Kept by the last deletion: Windows can't write over a file in use.
        if fs::read(&target).is_ok_and(|kept| kept == data) {
            continue;
        }
        fs::create_dir_all(target.parent().unwrap_or(dir)).map_err(|e| e.to_string())?;
        fs::write(target, data).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn neutts_uninstall<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    delete(neutts_dir(&app)?).await
}

async fn delete(dir: PathBuf) -> Result<(), String> {
    // Not while a download, of another window perhaps, puts the files there.
    let _installing = INSTALLING.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        // Held to the end: no window may open the model while it goes.
        let mut speaker = speaker();
        *speaker = None;
        uninstall(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes what a deletion had to keep, but not a download that can go on.
fn delete_leftovers(dir: &Path) {
    if !is_installed(dir) && !dir.join(BACKBONE).exists() {
        let _ = uninstall(dir);
    }
}

fn uninstall(dir: &Path) -> Result<(), String> {
    let remove = |result: std::io::Result<()>| match result {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    };
    remove(fs::remove_file(dir.join(INSTALLED)))?;
    for asset in &MODEL {
        remove(fs::remove_file(dir.join(asset.name)))?;
    }
    // Windows keeps the library until the app closes, if it was loaded: remove
    // the rest now, and the library the next time (delete_leftovers).
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
    }
    let _ = fs::remove_dir(dir);
    Ok(())
}

// ── The engine ───────────────────────────────────────────────────────

/// `neutts_options` of neutts.h.
#[repr(C)]
struct Options {
    n_threads: c_int,
    data_dir: *const c_char,
    neural_engine: c_int,
    telemetry: c_int,
    reserved: [c_int; 4],
}

type Handle = *mut c_void;
const OK: c_int = 0;

/// The functions of neutts.h that Readest calls.
struct Api {
    last_error: unsafe extern "C" fn() -> *const c_char,
    options_default: unsafe extern "C" fn() -> Options,
    model_open:
        unsafe extern "C" fn(*const c_char, *const c_char, *const Options, *mut Handle) -> c_int,
    model_close: unsafe extern "C" fn(Handle),
    voice_open: unsafe extern "C" fn(
        Handle,
        *const c_char,
        *const c_char,
        *const c_char,
        *mut Handle,
    ) -> c_int,
    voice_close: unsafe extern "C" fn(Handle),
    synthesize: unsafe extern "C" fn(
        Handle,
        Handle,
        *const c_char,
        *const c_char,
        u64,
        *mut Handle,
    ) -> c_int,
    audio_samples: unsafe extern "C" fn(Handle, *mut usize) -> *const f32,
    audio_cut_short: unsafe extern "C" fn(Handle) -> c_int,
    audio_word_count: unsafe extern "C" fn(Handle) -> c_int,
    audio_word: unsafe extern "C" fn(
        Handle,
        c_int,
        *mut *const c_char,
        *mut c_double,
        *mut c_double,
    ) -> c_int,
    audio_free: unsafe extern "C" fn(Handle),
}

impl Api {
    /// The engine, loaded once and kept until the app closes: threads it has
    /// run on hold destructors inside it, and unloading it crashes them.
    fn load(dir: &Path, engine: &Engine) -> Result<&'static Api, String> {
        static API: OnceLock<Api> = OnceLock::new();
        if let Some(api) = API.get() {
            return Ok(api);
        }
        let path = engine.library_path(dir)?;
        // SAFETY: the file is the pinned build, whose functions have the
        // signatures above (runtime/include/neutts.h at v2.0.1).
        let api = unsafe {
            let library = Library::new(&path).map_err(|e| e.to_string())?;
            macro_rules! function {
                ($name:literal) => {
                    *library.get($name).map_err(|e| e.to_string())?
                };
            }
            let api = Api {
                last_error: function!(b"neutts_last_error\0"),
                options_default: function!(b"neutts_options_default\0"),
                model_open: function!(b"neutts_model_open\0"),
                model_close: function!(b"neutts_model_close\0"),
                voice_open: function!(b"neutts_voice_open\0"),
                voice_close: function!(b"neutts_voice_close\0"),
                synthesize: function!(b"neutts_synthesize\0"),
                audio_samples: function!(b"neutts_audio_samples\0"),
                audio_cut_short: function!(b"neutts_audio_cut_short\0"),
                audio_word_count: function!(b"neutts_audio_word_count\0"),
                audio_word: function!(b"neutts_audio_word\0"),
                audio_free: function!(b"neutts_audio_free\0"),
            };
            std::mem::forget(library);
            api
        };
        Ok(API.get_or_init(|| api))
    }

    /// Why the last call on this thread failed.
    fn error(&self) -> String {
        // SAFETY: a NUL-terminated string that stays valid until the next call.
        unsafe { CStr::from_ptr((self.last_error)()) }
            .to_string_lossy()
            .into_owned()
    }
}

/// How the engine opens a path: with fopen, which on Windows takes the
/// system's code page. A folder it can't spell goes by its short name.
#[cfg(windows)]
fn c_path(path: &Path) -> Result<CString, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{BOOL, PCWSTR};
    use windows::Win32::Globalization::{
        GetACP, WideCharToMultiByte, CP_ACP, CP_UTF8, WC_NO_BEST_FIT_CHARS,
    };
    use windows::Win32::Storage::FileSystem::GetShortPathNameW;

    // UTF-8, which Windows offers as an option, has every character. The call
    // below isn't documented to work with it.
    // SAFETY: takes and changes nothing.
    if unsafe { GetACP() } == CP_UTF8 {
        let path = path.to_str().ok_or("the folder's name isn't Unicode")?;
        return CString::new(path).map_err(|e| e.to_string());
    }
    let encode = |wide: &[u16]| -> Option<CString> {
        let mut lossy = BOOL(0);
        let mut bytes = vec![0u8; wide.len() * 4];
        // SAFETY: the buffers outlive the call.
        let length = unsafe {
            WideCharToMultiByte(
                CP_ACP,
                WC_NO_BEST_FIT_CHARS,
                wide,
                Some(&mut bytes),
                None,
                Some(&mut lossy),
            )
        };
        bytes.truncate(usize::try_from(length).ok()?);
        (length > 0 && !lossy.as_bool()).then(|| CString::new(bytes).ok())?
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    encode(&wide)
        .or_else(|| {
            let terminated: Vec<u16> = wide.iter().copied().chain([0]).collect();
            let mut short = vec![0u16; 1024];
            // SAFETY: `terminated` ends in NUL and outlives the call.
            let length =
                unsafe { GetShortPathNameW(PCWSTR(terminated.as_ptr()), Some(&mut short)) };
            encode(short.get(..length as usize)?)
        })
        .ok_or_else(|| format!("NeuTTS can't open {}", path.display()))
}

#[cfg(not(windows))]
fn c_path(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_encoded_bytes()).map_err(|e| e.to_string())
}

/// voices/voices.json: the language and words of each voice's recording.
#[derive(Deserialize)]
struct VoiceInfo {
    language: String,
    transcript: String,
}

/// The voices of the download and one of the app's own: Feng, a deeper man than
/// Neuphonic's two for Chinese. Neuphonic's encoder made its file from a whole
/// recording of FLEURS (Google, CC BY 4.0): `cmn_hans_cn`, test, recording
/// 15342621548518573688. With a part of it, the voice sounds higher.
fn known_voices(dir: &Path) -> Result<HashMap<String, VoiceInfo>, String> {
    let voices = dir.join("voices");
    let known = fs::read(voices.join("voices.json")).map_err(|e| e.to_string())?;
    let mut known: HashMap<_, _> = serde_json::from_slice(&known).map_err(|e| e.to_string())?;
    // The engine opens a voice by its path. The others can read without this file.
    let _ = fs::write(
        voices.join("feng.mtv"),
        include_bytes!("../voices/feng.mtv"),
    );
    let feng = VoiceInfo {
        language: "zh".into(),
        transcript: "从传统意义上讲，海军的任务是确保国家保持运输人员和货物的能力，同时，干扰敌人运输其人员和货物的能力。".into(),
    };
    known.insert("feng".into(), feng);
    Ok(known)
}

/// The open model. Closed when Read Aloud ends, as it holds over 100 MB.
struct Speaker {
    api: &'static Api,
    model: NonNull<c_void>,
    voices: HashMap<String, NonNull<c_void>>,
    known: HashMap<String, VoiceInfo>,
    dir: PathBuf,
}

// SAFETY: the engine allows calls from any thread, one at a time, which the
// SPEAKER lock sees to.
unsafe impl Send for Speaker {}

static SPEAKER: Mutex<Option<Speaker>> = Mutex::new(None);

fn speaker() -> MutexGuard<'static, Option<Speaker>> {
    SPEAKER.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Drop for Speaker {
    fn drop(&mut self) {
        // SAFETY: opened by this model, and closed once, voices first.
        unsafe {
            for voice in self.voices.values() {
                (self.api.voice_close)(voice.as_ptr());
            }
            (self.api.model_close)(self.model.as_ptr());
        }
    }
}

impl Speaker {
    fn open(dir: &Path, engine: &Engine) -> Result<Self, String> {
        let known = known_voices(dir)?;
        let api = Api::load(dir, engine)?;
        let data = c_path(&dir.join("neutts-data"))?;
        let (backbone, decoder) = (c_path(&dir.join(BACKBONE))?, c_path(&dir.join(DECODER))?);
        let mut model = null_mut();
        // SAFETY: the strings and options outlive the call.
        let status = unsafe {
            let options = Options {
                data_dir: data.as_ptr(),
                // On by default: usage counts for Neuphonic.
                telemetry: 0,
                ..(api.options_default)()
            };
            (api.model_open)(backbone.as_ptr(), decoder.as_ptr(), &options, &mut model)
        };
        match NonNull::new(model) {
            Some(model) if status == OK => Ok(Self {
                api,
                model,
                voices: HashMap::new(),
                known,
                dir: dir.to_path_buf(),
            }),
            _ => Err(api.error()),
        }
    }

    fn voice(&mut self, name: &str) -> Result<NonNull<c_void>, String> {
        if let Some(voice) = self.voices.get(name) {
            return Ok(*voice);
        }
        let info = self.known.get(name).ok_or("unknown voice")?;
        let path = c_path(&self.dir.join("voices").join(format!("{name}.mtv")))?;
        let transcript = CString::new(info.transcript.as_str()).map_err(|e| e.to_string())?;
        let language = CString::new(info.language.as_str()).map_err(|e| e.to_string())?;
        let mut voice = null_mut();
        // SAFETY: the model is open and the strings outlive the call.
        let status = unsafe {
            (self.api.voice_open)(
                self.model.as_ptr(),
                path.as_ptr(),
                transcript.as_ptr(),
                language.as_ptr(),
                &mut voice,
            )
        };
        match NonNull::new(voice) {
            Some(voice) if status == OK => {
                self.voices.insert(name.to_string(), voice);
                Ok(voice)
            }
            _ => Err(self.api.error()),
        }
    }

    /// Reads `text` in the voice's own language.
    fn speak(&mut self, voice: &str, text: &str) -> Result<Speech, SpeakError> {
        let handle = self.voice(voice).map_err(SpeakError::Failed)?;
        let language = CString::new(self.known[voice].language.as_str())
            .map_err(|e| SpeakError::Failed(e.to_string()))?;
        speak_in_parts(text, &mut |text| self.synthesize(handle, &language, text))
    }

    fn synthesize(
        &self,
        voice: NonNull<c_void>,
        language: &CStr,
        text: &str,
    ) -> Result<Speech, SpeakError> {
        let api = self.api;
        let text = CString::new(text.replace('\0', "")).unwrap_or_default();
        let mut audio = null_mut();
        // SAFETY: the model and voice are open, the strings outlive the calls,
        // and the audio is read before it is freed.
        unsafe {
            let status = (api.synthesize)(
                self.model.as_ptr(),
                voice.as_ptr(),
                text.as_ptr(),
                language.as_ptr(),
                0,
                &mut audio,
            );
            if status != OK || audio.is_null() {
                return Err(SpeakError::from_engine(api.error()));
            }
            let mut length = 0;
            let samples = (api.audio_samples)(audio, &mut length);
            let samples = if samples.is_null() {
                Vec::new()
            } else {
                std::slice::from_raw_parts(samples, length).to_vec()
            };
            let words = (0..(api.audio_word_count)(audio))
                .filter_map(|i| {
                    let (mut text, mut start, mut end) = (std::ptr::null(), 0.0, 0.0);
                    let status = (api.audio_word)(audio, i, &mut text, &mut start, &mut end);
                    (status == OK && !text.is_null()).then(|| Word {
                        text: CStr::from_ptr(text).to_string_lossy().into_owned(),
                        start,
                        end,
                    })
                })
                .collect();
            let cut_short = (api.audio_cut_short)(audio) != 0;
            (api.audio_free)(audio);
            if cut_short {
                return Err(SpeakError::TooLong);
            }
            Ok(Speech { samples, words })
        }
    }
}

// ── Speech ───────────────────────────────────────────────────────────

/// A word as the voice read it ("1984" is three), in seconds.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Word {
    text: String,
    start: f64,
    end: f64,
}

#[derive(Debug, PartialEq)]
struct Speech {
    samples: Vec<f32>,
    words: Vec<Word>,
}

#[derive(Debug, PartialEq)]
enum SpeakError {
    /// Over the 30 s that one request speaks.
    TooLong,
    /// Nothing in the text to read, as in "* * *".
    Nothing,
    Failed(String),
}

impl SpeakError {
    /// The engine has one status for both of these; its words tell them apart.
    fn from_engine(message: String) -> Self {
        if message.contains("too long") {
            Self::TooLong
        } else if message.contains("nothing to say") {
            Self::Nothing
        } else {
            Self::Failed(message)
        }
    }
}

/// Where to cut a text the engine finds too long: after a clause near the
/// middle, else between words, else between characters.
fn cut_point(text: &str) -> Option<usize> {
    let text = text.trim_end();
    let middle = text.len() / 2;
    let mut previous = ' ';
    let mut cuts: Vec<(u8, usize)> = Vec::new();
    for (i, c) in text.char_indices() {
        let end = i + c.len_utf8();
        let clause =
            (c.is_whitespace() && ",;:—–".contains(previous)) || "，、；：。！？".contains(c);
        let near = i.abs_diff(middle) <= text.len() / 4;
        let kind = match c {
            _ if clause && near => 0,
            _ if c.is_whitespace() => 1,
            _ => 2,
        };
        if end < text.len() {
            cuts.push((kind, end));
        }
        previous = c;
    }
    cuts.into_iter()
        .min_by_key(|&(kind, end)| (kind, end.abs_diff(middle)))
        .map(|(_, end)| end)
}

fn speak_in_parts(
    text: &str,
    synthesize: &mut dyn FnMut(&str) -> Result<Speech, SpeakError>,
) -> Result<Speech, SpeakError> {
    match synthesize(text) {
        Err(SpeakError::TooLong) => {}
        result => return result,
    }
    let (first, second) = text.split_at(cut_point(text).ok_or(SpeakError::Nothing)?);
    let first = speak_in_parts(first, synthesize);
    let second = speak_in_parts(second, synthesize);
    let (mut speech, rest) = match (first, second) {
        (Ok(first), Ok(second)) => (first, second),
        // A part of only signs is left out.
        (Ok(speech), Err(SpeakError::Nothing)) | (Err(SpeakError::Nothing), Ok(speech)) => {
            return Ok(speech)
        }
        (Err(error), _) | (_, Err(error)) => return Err(error),
    };
    let pause = (CUT_PAUSE_SECONDS * f64::from(SAMPLE_RATE)) as usize;
    speech.samples.resize(speech.samples.len() + pause, 0.0);
    let offset = speech.samples.len() as f64 / f64::from(SAMPLE_RATE);
    speech.samples.extend(rest.samples);
    speech.words.extend(rest.words.into_iter().map(|word| Word {
        start: word.start + offset,
        end: word.end + offset,
        ..word
    }));
    Ok(speech)
}

/// The words as JSON after its length (u32, little-endian), then a WAV file.
fn encode(speech: &Speech) -> Result<Vec<u8>, String> {
    let words = serde_json::to_vec(&speech.words).map_err(|e| e.to_string())?;
    let data_size = speech.samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(4 + words.len() + 44 + data_size as usize);
    out.extend((words.len() as u32).to_le_bytes());
    out.extend(words);
    out.extend(b"RIFF");
    out.extend((36 + data_size).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // PCM
    out.extend(1u16.to_le_bytes()); // mono
    out.extend(SAMPLE_RATE.to_le_bytes());
    out.extend((SAMPLE_RATE * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data_size.to_le_bytes());
    for sample in &speech.samples {
        out.extend(((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    Ok(out)
}

/// One sentence, or an empty response when it has nothing to read.
#[tauri::command]
pub async fn neutts_synthesize<R: Runtime>(
    app: AppHandle<R>,
    voice: String,
    text: String,
) -> Result<Response, String> {
    let engine = engine().ok_or("no NeuTTS engine for this device")?;
    let dir = neutts_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut speaker = speaker();
        if speaker.is_none() {
            if !is_installed(&dir) {
                return Err("NeuTTS is not downloaded".into());
            }
            *speaker = Some(Speaker::open(&dir, &engine)?);
        }
        let speaker = speaker.as_mut().ok_or("NeuTTS is not open")?;
        match speaker.speak(&voice, &text) {
            Ok(speech) => encode(&speech).map(Response::new),
            Err(SpeakError::Nothing | SpeakError::TooLong) => Ok(Response::new(Vec::new())),
            Err(SpeakError::Failed(message)) => Err(message),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Frees the model's memory. The next sentence opens it again.
#[tauri::command]
pub async fn neutts_unload() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| *speaker() = None)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn speech(text: &str) -> Speech {
        Speech {
            samples: vec![0.5; SAMPLE_RATE as usize],
            words: vec![Word {
                text: text.trim().to_string(),
                start: 0.0,
                end: 1.0,
            }],
        }
    }

    /// An engine that refuses text over `limit` characters, as NeuTTS does over 30 s.
    fn speak(text: &str, limit: usize) -> (Result<Speech, SpeakError>, Vec<String>) {
        let mut spoken = Vec::new();
        let result = speak_in_parts(text, &mut |part| {
            if part.chars().count() > limit {
                return Err(SpeakError::TooLong);
            }
            if !part.chars().any(char::is_alphanumeric) {
                return Err(SpeakError::Nothing);
            }
            spoken.push(part.trim().to_string());
            Ok(speech(part))
        });
        (result, spoken)
    }

    #[test]
    fn a_sentence_that_fits_is_spoken_whole() {
        let (result, spoken) = speak("One, two.", 20);
        assert_eq!(result, Ok(speech("One, two.")));
        assert_eq!(spoken, ["One, two."]);
    }

    #[test]
    fn a_long_sentence_is_cut_at_clauses_and_joined_in_time() {
        let (result, spoken) = speak("It cost 1,250 in all, and nobody paid.", 25);
        assert_eq!(spoken, ["It cost 1,250 in all,", "and nobody paid."]);
        let result = result.unwrap();
        let at = 1.0 + CUT_PAUSE_SECONDS;
        assert_eq!((result.words[1].start, result.words[1].end), (at, at + 1.0));
        assert_eq!(
            result.samples.len(),
            ((2.0 + CUT_PAUSE_SECONDS) * f64::from(SAMPLE_RATE)) as usize
        );
    }

    #[test]
    fn text_without_clauses_or_spaces_is_still_cut() {
        assert_eq!(speak("one two three four", 10).1, ["one two", "three four"]);
        let (_, spoken) = speak("黛玉方进入房时，只见两个人搀着一位老母", 12);
        assert_eq!(spoken, ["黛玉方进入房时，", "只见两个人搀着一位老母"]);
        assert_eq!(speak("一二三四五六", 3).1.concat(), "一二三四五六");
    }

    #[test]
    fn a_part_with_nothing_to_read_is_left_out() {
        let (result, spoken) = speak("The end of it, * * * * * * * *", 16);
        assert_eq!(spoken, ["The end of it,"]);
        assert!(result.is_ok());
        assert_eq!(speak("* * * * * * * * * *", 5).0, Err(SpeakError::Nothing));
    }

    #[test]
    fn engine_messages_are_told_apart() {
        let too_long = "the text is too long: about 69 s of speech, and one request speaks at most 30 s: split it";
        assert_eq!(
            SpeakError::from_engine(too_long.into()),
            SpeakError::TooLong
        );
        assert_eq!(
            SpeakError::from_engine("nothing to say in the text".into()),
            SpeakError::Nothing
        );
        assert_eq!(
            SpeakError::from_engine("out of memory".into()),
            SpeakError::Failed("out of memory".into())
        );
    }

    #[test]
    fn speech_is_sent_as_its_words_and_a_wav_file() {
        let bytes = encode(&Speech {
            samples: vec![0.0, 1.0, -2.0],
            words: speech("Hi").words,
        })
        .unwrap();
        let length = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        assert_eq!(
            &bytes[4..4 + length],
            br#"[{"text":"Hi","start":0.0,"end":1.0}]"#
        );
        let wav = &bytes[4 + length..];
        assert_eq!((&wav[..4], &wav[8..16]), (&b"RIFF"[..], &b"WAVEfmt "[..]));
        assert_eq!(u32::from_le_bytes(wav[4..8].try_into().unwrap()), 36 + 6);
        assert_eq!(wav[44..], [0, 0, 0xff, 0x7f, 0x01, 0x80]);
    }

    /// Serves `files` over HTTP, each to one request, and returns its address.
    fn serve(files: Vec<(&'static str, Vec<u8>)>) -> String {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = [0; 1024];
                let length = stream.read(&mut request).unwrap();
                let request = String::from_utf8_lossy(&request[..length]).into_owned();
                let name = request.split([' ', '/']).nth(2).unwrap_or_default();
                let body = files.iter().find(|(file, _)| *file == name);
                let head = if body.is_some() {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let body = body.map_or(&[][..], |(_, body)| body);
                let length = body.len();
                write!(
                    stream,
                    "HTTP/1.1 {head}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
                stream.write_all(body).unwrap();
            }
        });
        address
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("readest-neutts-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn only_the_expected_file_is_kept() {
        let asset = |sha256| Asset {
            name: "voice.bin",
            size: 5,
            sha256,
        };
        let dir = temp_dir();
        let path = dir.join("voice.bin");
        let cdn = serve(vec![("voice.bin", b"hello".to_vec())]);

        let other = "0000000000000000000000000000000000000000000000000000000000000000";
        let error = download(&cdn, &asset(other), &path, |_| {}).await;
        assert_eq!(error, Err("voice.bin is not the expected file".into()));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);

        let hello = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        assert_eq!(download(&cdn, &asset(hello), &path, |_| {}).await, Ok(()));
        assert_eq!(fs::read(&path).unwrap(), b"hello");
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_cancelled_download_leaves_nothing_behind() {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let cdn = format!("http://{}", listener.local_addr().unwrap());
        // Sends half of the file, then nothing more.
        std::thread::spawn(move || {
            let mut stream = listener.accept().unwrap().0;
            stream.read(&mut [0; 1024]).unwrap();
            let half = b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhello";
            stream.write_all(half).unwrap();
            std::thread::park();
        });
        let asset = Asset {
            name: "voice.bin",
            size: 10,
            sha256: "",
        };
        let dir = temp_dir();
        let path = dir.join("voice.bin");
        let half = tokio::sync::Notify::new();
        // Dropped halfway, as cancel_download does.
        tokio::select! {
            _ = download(&cdn, &asset, &path, |_| half.notify_one()) => panic!("not cancelled"),
            _ = half.notified() => {}
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_voice_of_the_app_joins_those_of_the_download() {
        let dir = temp_dir();
        let voices = dir.join("voices");
        fs::create_dir(&voices).unwrap();
        let wei = r#"{"wei": {"language": "zh", "transcript": "原子如此微小", "extra": 1}}"#;
        fs::write(voices.join("voices.json"), wei).unwrap();
        let known = known_voices(&dir).unwrap();
        assert_eq!(known["wei"].transcript, "原子如此微小");
        assert_eq!(known["feng"].language, "zh");
        assert!(fs::read(voices.join("feng.mtv")).unwrap().len() > 300_000);
        // On a full disk, only this voice is missing.
        fs::remove_file(voices.join("feng.mtv")).unwrap();
        fs::create_dir(voices.join("feng.mtv")).unwrap();
        assert!(known_voices(&dir).is_ok_and(|known| known.contains_key("wei")));
        // It goes with the download.
        assert_eq!(uninstall(&dir), Ok(()));
        assert!(!dir.exists());
    }

    #[test]
    fn deleting_leaves_nothing_and_can_be_repeated() {
        let dir = temp_dir();
        for name in [BACKBONE, DECODER, "libneutts.so"] {
            fs::write(dir.join(name), "x").unwrap();
        }
        fs::write(dir.join(INSTALLED), installed_for(ARCH)).unwrap();
        assert!(is_installed(&dir));
        assert_eq!(uninstall(&dir), Ok(()));
        assert!(!dir.exists());
        assert_eq!(uninstall(&dir), Ok(()));
    }

    // Windows can't delete or overwrite a file that is in use; a folder without
    // write permission stands in for it here.
    #[cfg(unix)]
    #[test]
    fn a_file_in_use_does_not_keep_the_others() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        let in_use = [dir.join("a"), dir.join("m"), dir.join("z")];
        for path in &in_use {
            fs::create_dir(path).unwrap();
            fs::write(path.join("zh_g2p.bin"), "x").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o555)).unwrap();
        }
        for i in 0..30 {
            fs::write(dir.join(format!("{i}.mtv")), "x").unwrap();
        }
        let deleted = uninstall(&dir);
        let left = fs::read_dir(&dir).unwrap().count();
        for path in &in_use {
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!((deleted, left), (Ok(()), in_use.len()));
    }

    #[tokio::test]
    async fn deleting_waits_for_a_download_to_finish() {
        let dir = temp_dir();
        fs::write(dir.join(BACKBONE), "x").unwrap();
        let installing = INSTALLING.lock().await;
        let mut deletion = tokio::spawn(delete(dir.clone()));
        let early = tokio::time::timeout(Duration::from_millis(200), &mut deletion).await;
        assert!(early.is_err() && dir.join(BACKBONE).exists());
        drop(installing);
        assert_eq!(deletion.await.unwrap(), Ok(()));
        assert!(!dir.exists());
    }

    #[test]
    fn leftovers_go_but_a_started_download_stays() {
        let dir = temp_dir();
        fs::write(dir.join(BACKBONE), "x").unwrap();
        delete_leftovers(&dir);
        assert!(dir.join(BACKBONE).exists());
        fs::remove_file(dir.join(BACKBONE)).unwrap();
        fs::write(dir.join("neutts.dll"), "x").unwrap();
        delete_leftovers(&dir);
        assert!(!dir.exists());
    }

    #[test]
    fn a_file_in_use_is_kept_when_it_is_the_same() {
        let dir = temp_dir();
        let package = dir.join("package.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&package).unwrap());
        zip.start_file("data/zh_g2p.bin", zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut zip, b"dictionary").unwrap();
        zip.finish().unwrap();
        unpack(&package, &dir).unwrap();

        let path = dir.join("data/zh_g2p.bin");
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();
        assert_eq!(unpack(&package, &dir), Ok(()));
        assert_eq!(fs::read(&path).unwrap(), b"dictionary");
    }

    #[test]
    fn an_engine_for_another_processor_is_not_installed() {
        let dir = temp_dir();
        fs::write(dir.join(INSTALLED), installed_for("another")).unwrap();
        assert!(!is_installed(&dir), "took another processor's engine");
    }

    #[test]
    fn an_app_built_without_its_engine_has_none() {
        let engine = Engine {
            package: Asset {
                name: "data.zip",
                size: 0,
                sha256: "",
            },
            library: "libneutts-left-out.so",
            library_sha256: None,
        };
        assert!(!engine.is_there(), "offers voices that can't read");
    }

    #[test]
    fn the_app_store_app_has_no_engine() {
        assert_eq!(
            engine_for(false).is_some(),
            ENGINE.is_some() && cpu_can_run()
        );
        assert!(engine_for(true).is_none(), "a sandboxed app got an engine");
    }

    /// Reads real sentences with the files of scripts/build-neutts-packages.sh:
    /// NEUTTS_PACKAGES=<output-dir>/neutts/2.0.1 cargo test -p Readest --lib neutts -- --ignored
    #[tokio::test]
    #[ignore = "needs the downloaded model"]
    async fn the_real_engine_installs_speaks_and_uninstalls() {
        let packages = PathBuf::from(std::env::var("NEUTTS_PACKAGES").unwrap());
        let engine = engine().unwrap();
        let read = |name: &'static str| (name, fs::read(packages.join(name)).unwrap());
        let cdn = serve(vec![
            read(BACKBONE),
            read(DECODER),
            read(engine.package.name),
        ]);
        // A name the Windows code page may not have.
        let dir = temp_dir().join("Zoë 黛玉");
        let percent = std::cell::Cell::new(0);
        install(&cdn, &dir, &engine, |p| percent.set(p))
            .await
            .unwrap();
        assert!(is_installed(&dir) && percent.get() == 100);

        let mut speaker = Speaker::open(&dir, &engine).unwrap();
        let speech = speaker
            .speak("amelia", "It was the best of times.")
            .unwrap();
        assert_eq!(speech.words.len(), 6);
        assert!(speech.samples.iter().any(|s| s.abs() > 0.1));
        let long = "Call me Ishmael, she said, and so they did. ".repeat(20);
        let speech = speaker.speak("oscar", &long).unwrap();
        assert_eq!(speech.words.len(), 9 * 20);
        assert!(speech.samples.len() > 40 * SAMPLE_RATE as usize);
        assert_eq!(speaker.speak("mei", "……"), Err(SpeakError::Nothing));
        assert!(speaker.speak("../oscar", "Hi.").is_err());
        // Its dictionary can still be open when it is deleted.
        assert!(speaker.speak("mei", "你好。").is_ok());
        assert!(speaker.speak("feng", "你好。").is_ok());

        drop(speaker);
        uninstall(&dir).unwrap();
        install(&cdn, &dir, &engine, |_| {}).await.unwrap();
        let mut speaker = Speaker::open(&dir, &engine).unwrap();
        assert!(speaker.speak("mei", "你好。").is_ok());
        drop(speaker);
        let _ = fs::remove_dir_all(dir.parent().unwrap());
    }
}
