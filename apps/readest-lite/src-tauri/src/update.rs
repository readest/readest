//! The update in the app, for a device whose `run.sh` names its package. Readest downloads the
//! package of a newer version; `install_update` checks its signature and unpacks it beside the
//! library, and the app starts again. There `run.sh` moves the new files over its own before it
//! starts the app: the program is in use until then.

use std::{
    fs::{self, File},
    io::Read,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use tauri::{AppHandle, Manager, Runtime};

use crate::transfer::ensure_path_allowed;

/// What `run.sh` starts the app again for, on a device where it waits for the app.
const RESTART: i32 = 75;

static RESTARTING: AtomicBool = AtomicBool::new(false);

/// The device's package in latest.json's `platforms`, as "kobo". None on a computer, which has none.
pub fn package() -> Option<String> {
    std::env::var("READEST_LITE_PACKAGE").ok()
}

/// Installs the downloaded package at `path` and starts the app again. Returns only if that failed.
#[tauri::command]
pub async fn install_update<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    signature: String,
) -> Result<(), String> {
    let package = ensure_path_allowed(&app, &path)?;
    // run.sh's HOME is the folder the library is in
    let update = app
        .path()
        .home_dir()
        .map_err(|e| e.to_string())?
        .join("update");
    tauri::async_runtime::spawn_blocking(move || {
        let result = verify(&package, &signature, &public_key())
            .and_then(|()| unpack(&package, &update).map_err(|e| e.to_string()));
        let _ = fs::remove_file(&package);
        result
    })
    .await
    .map_err(|e| e.to_string())??;
    RESTARTING.store(true, Ordering::Relaxed);
    app.exit(0);
    std::future::pending().await
}

/// Once the app has closed: starts it again if it closed for that.
pub fn restart_if_asked() {
    if !RESTARTING.load(Ordering::Relaxed) {
        return;
    }
    // AppLoad on a reMarkable shows the window of the process it started: that one becomes run.sh.
    if let Some(launcher) = std::env::var_os("READEST_LITE_LAUNCHER") {
        eprintln!("{}", std::process::Command::new(launcher).exec());
    }
    std::process::exit(RESTART);
}

/// The key Readest's own updater checks with.
fn public_key() -> String {
    let conf: serde_json::Value = serde_json::from_str(include_str!(
        "../../../readest-app/src-tauri/tauri.conf.json"
    ))
    .expect("tauri.conf.json");
    conf["plugins"]["updater"]["pubkey"]
        .as_str()
        .expect("plugins.updater.pubkey")
        .to_string()
}

/// Checks `package` against the `signature` latest.json has for it, as readest-app's
/// nightly_update.rs does, but without reading 60 MB into memory.
fn verify(package: &Path, signature: &str, public_key: &str) -> Result<(), String> {
    let text = |base64: &str| {
        let bytes = STANDARD.decode(base64).map_err(|e| e.to_string())?;
        String::from_utf8(bytes).map_err(|e| e.to_string())
    };
    let key = PublicKey::decode(&text(public_key)?).map_err(|e| e.to_string())?;
    let signature = Signature::decode(&text(signature)?).map_err(|e| e.to_string())?;
    let mut verifier = key.verify_stream(&signature).map_err(|e| e.to_string())?;
    let mut file = File::open(package).map_err(|e| e.to_string())?;
    let mut buf = vec![0; 1 << 16];
    loop {
        match file.read(&mut buf).map_err(|e| e.to_string())? {
            0 => break,
            n => verifier.update(&buf[..n]),
        }
    }
    verifier.finalize().map_err(|e| e.to_string())
}

/// Unpacks the package's app folder, the one with `run.sh` in it, as the folder `update`, which is
/// there only once it is complete. A Kobo's package also has the menu's entry: that stays as it is on
/// the device.
fn unpack(package: &Path, update: &Path) -> std::io::Result<()> {
    let part = update.with_extension("part");
    for old in [update, &part] {
        if old.exists() {
            fs::remove_dir_all(old)?;
        }
    }
    let result = extract(package, &part).and_then(|app| {
        // the folders the files are in, too, before `update` is there
        std::process::Command::new("sync").status()?;
        fs::rename(app, update)
    });
    let _ = fs::remove_dir_all(&part);
    result
}

/// Unpacks `package` into `dir`, on the disk for good, and returns the folder `run.sh` is in.
fn extract(package: &Path, dir: &Path) -> std::io::Result<PathBuf> {
    let file = File::open(package)?;
    if package.extension().is_some_and(|e| e == "zip") {
        zip::ZipArchive::new(file)?.extract(dir)?;
    } else {
        tar::Archive::new(flate2::read::GzDecoder::new(file)).unpack(dir)?;
    }
    let mut app = None;
    for entry in walkdir::WalkDir::new(dir) {
        let entry = entry?;
        if entry.file_type().is_file() {
            File::open(entry.path())?.sync_all()?;
            if entry.file_name() == "run.sh" {
                app = entry.path().parent().map(Path::to_path_buf);
            }
        }
    }
    app.ok_or_else(|| std::io::Error::other("no run.sh in the package"))
}

#[cfg(test)]
mod tests {
    use std::{
        io::Write,
        os::unix::fs::{OpenOptionsExt, PermissionsExt},
    };

    use super::*;

    // The throwaway key and signature of nightly_update.rs's tests, over the bytes in DATA.
    const DATA: &[u8] = b"readest-nightly-verify-test\n";
    const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEZFQTAxMjIzNUEwRkE0OUIKUldTYnBBOWFJeEtnL2x4Q3dKR3dSWVJCY3dLNXdCR1l4d1YyVkhaZUppOVVNVm1kOGprbU85bTMK";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTYnBBOWFJeEtnL3RvRC83dEJEUXZONVFZM1hranhKTUZxQzllR2lGWnNjckZMbCtOa3RXMi80aFdDYUNDUkdOa0NqUjJUQkZDL2dqaUVTeURlNzI0cW1BcUlZY2ZsOGcwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzgxNDE0MzExCWZpbGU6bnYuYmluCkQzajlpbVZPOXVDYXdna2JBVWZ0TTE4K1d1cWdEYWVYQzVraGh4U1ZuOGNSTDZaOU5zV093OEVDajBvV0JydVV5VGY2K0tkb0hBbGJHYWprK0NsNUN3PT0K";

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("readest-lite-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Runs a device's own packaging script over a stand-in program, so the package is as published.
    fn package(device: &str, dir: &Path, name: &str) -> PathBuf {
        let write = |name: &str| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o755)
                .open(dir.join(name))
                .unwrap();
            // llvm-strip takes programs only
            file.write_all(&fs::read("/bin/true").unwrap()).unwrap();
        };
        ["readest-lite", "fbdepth", "ntx_io"]
            .into_iter()
            .for_each(write);
        fs::create_dir_all(dir.join("fonts")).unwrap();
        fs::write(dir.join("fonts/A.ttf"), "font").unwrap();
        let out = dir.join(name);
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../devices")
            .join(device)
            .join("package.sh");
        let fonts = format!("{}_FONTS", device.to_uppercase());
        let status = std::process::Command::new(script)
            .arg(dir.join("readest-lite"))
            .arg(&out)
            .env(fonts, dir.join("fonts"))
            .status()
            .unwrap();
        assert!(status.success());
        out
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut files: Vec<_> = walkdir::WalkDir::new(dir)
            .into_iter()
            .map(|e| e.unwrap().into_path())
            .filter(|p| p.is_file())
            .map(|p| p.strip_prefix(dir).unwrap().display().to_string())
            .collect();
        files.sort();
        files
    }

    #[test]
    fn only_a_package_signed_with_the_key_is_taken() {
        let dir = temp("verify");
        let package = dir.join("package");
        fs::write(&package, DATA).unwrap();
        assert_eq!(verify(&package, SIGNATURE, PUBKEY), Ok(()));
        assert!(verify(&package, SIGNATURE, &public_key()).is_err());
        assert!(verify(&package, "", PUBKEY).is_err());
        fs::write(&package, b"readest-nightly-verify-TAMPERED\n").unwrap();
        assert!(verify(&package, SIGNATURE, PUBKEY).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    /// What `run.sh` moves over its own folder: that folder's files, still programs, and none of what
    /// a Kobo package has beside it.
    #[test]
    fn a_package_unpacks_to_its_app_folder() {
        for (device, name, expected) in [
            (
                "kindle",
                "a.zip",
                vec![
                    "bin/readest",
                    "config.xml",
                    "fonts/A.ttf",
                    "menu.json",
                    "run.sh",
                ],
            ),
            (
                "kobo",
                "a.zip",
                vec![
                    "fbdepth",
                    "fonts/A.ttf",
                    "ntx_io",
                    "power.sh",
                    "readest",
                    "run.sh",
                ],
            ),
            (
                "remarkable",
                "a.tar.gz",
                vec![
                    "external.manifest.json",
                    "fonts/A.ttf",
                    "icon.png",
                    "readest",
                    "run.sh",
                ],
            ),
        ] {
            let dir = temp(device);
            let package = package(device, &dir, name);
            let update = dir.join("update");
            // left by an earlier version
            fs::create_dir_all(update.join("old")).unwrap();
            fs::write(update.join("old/file"), "").unwrap();
            unpack(&package, &update).unwrap();
            assert_eq!(files(&update), expected, "{device}");
            assert!(!dir.join("update.part").exists());
            let mode = fs::metadata(update.join("run.sh")).unwrap().permissions();
            assert_ne!(mode.mode() & 0o100, 0, "{device}: run.sh can't be run");
            fs::remove_dir_all(dir).unwrap();
        }
    }

    /// A package that can't be read leaves nothing for `run.sh` to move.
    #[test]
    fn a_broken_package_leaves_no_update() {
        let dir = temp("broken");
        let whole = package("kobo", &dir, "a.zip");
        let bytes = fs::read(&whole).unwrap();
        fs::write(&whole, &bytes[..bytes.len() / 2]).unwrap();
        assert!(unpack(&whole, &dir.join("update")).is_err());
        assert!(!dir.join("update").exists() && !dir.join("update.part").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
