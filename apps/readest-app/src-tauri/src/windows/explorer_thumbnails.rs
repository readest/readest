use std::{io, path::Path};
use winreg::{
    enums::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_CREATED_NEW_KEY},
    RegKey,
};

const PROVIDER: &str = "{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}";
const THUMBNAIL_HANDLER: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
const EXTRACT_IMAGE_HANDLER: &str = "{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}";
const EXTENSIONS: [&str; 9] = [
    "epub", "mobi", "azw", "azw3", "kf8", "fb2", "cbz", "cbr", "pdf",
];
const OPEN_WITH_EXTENSIONS: [&str; 3] = ["txt", "pdf", "cbz"];
const PREFERENCE_KEY: &str = r"Software\Readest";
const PREFERENCE_VALUE: &str = "ExplorerThumbnails";

type RollbackEntry = (String, RegKey, Option<winreg::RegValue>, bool);

pub(super) fn get_explorer_thumbnails_enabled() -> Result<bool, String> {
    get_enabled(&RegKey::predef(HKEY_CURRENT_USER)).map_err(|err| err.to_string())
}

pub(super) fn set_explorer_thumbnails_enabled(enabled: bool) -> Result<(), String> {
    set_enabled(
        &RegKey::predef(HKEY_CURRENT_USER),
        &RegKey::predef(HKEY_CLASSES_ROOT),
        enabled,
    )
    .map_err(|err| err.to_string())?;

    // SHCNE_ASSOCCHANGED, SHCNF_IDLIST: refresh Explorer's association cache.
    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(event: i32, flags: u32, item1: *const (), item2: *const ());
    }
    unsafe { SHChangeNotify(0x08000000, 0, std::ptr::null(), std::ptr::null()) };
    Ok(())
}

fn get_enabled(user: &RegKey) -> io::Result<bool> {
    match user
        .open_subkey(PREFERENCE_KEY)
        .and_then(|key| key.get_value::<u32, _>(PREFERENCE_VALUE))
    {
        Ok(value) => Ok(value == 1),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

fn reg_string(root: &RegKey, path: &str, name: &str) -> io::Result<Option<String>> {
    match root.open_subkey(path).and_then(|key| key.get_value(name)) {
        Ok(value) => Ok(Some(value)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn handler(root: &RegKey, path: &str) -> io::Result<Option<String>> {
    reg_string(root, path, "")
}

fn is_free_or_own(value: Option<&str>) -> bool {
    value.is_none_or(|v| v.is_empty() || v.eq_ignore_ascii_case(PROVIDER))
}

fn has_other_thumbnail_handler(user: &RegKey, classes: &RegKey, prefix: &str) -> io::Result<bool> {
    for guid in [THUMBNAIL_HANDLER, EXTRACT_IMAGE_HANDLER] {
        let slot = format!(r"{prefix}\ShellEx\{guid}");
        let user_slot = format!(r"Software\Classes\{slot}");
        if !is_free_or_own(handler(user, &user_slot)?.as_deref())
            || !is_free_or_own(handler(classes, &slot)?.as_deref())
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn active_prog_id(user: &RegKey, classes: &RegKey, extension: &str) -> io::Result<Option<String>> {
    let candidates = [
        (
            user,
            format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{extension}\UserChoiceLatest\ProgId"
            ),
            "ProgId",
        ),
        (
            user,
            format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{extension}\UserChoice"
            ),
            "ProgId",
        ),
        (user, format!(r"Software\Classes\.{extension}"), ""),
        (classes, format!(".{extension}"), ""),
    ];
    for (root, path, name) in candidates {
        if let Some(value) = reg_string(root, &path, name)? {
            if !value.is_empty() {
                return Ok(Some(value));
            }
        }
    }
    Ok(None)
}

fn is_readest_prog_id(user: &RegKey, classes: &RegKey, prog_id: &str) -> io::Result<bool> {
    let lower = prog_id.to_ascii_lowercase();
    if lower == "readest" || lower.starts_with("readest.") {
        return Ok(true);
    }
    if lower.starts_with(r"applications\") {
        return Ok(lower.contains("readest"));
    }
    let cmd_slot = format!(r"{prog_id}\shell\open\command");
    let user_cmd_slot = format!(r"Software\Classes\{cmd_slot}");
    let command = handler(user, &user_cmd_slot)?.or(handler(classes, &cmd_slot)?);
    Ok(command.is_some_and(|cmd| cmd.to_ascii_lowercase().contains("readest")))
}

fn can_claim_extension(user: &RegKey, classes: &RegKey, extension: &str) -> io::Result<bool> {
    let ext_prefix = format!(".{extension}");
    if has_other_thumbnail_handler(user, classes, &ext_prefix)? {
        return Ok(false);
    }
    let system_prefix = format!(r"SystemFileAssociations\.{extension}");
    if has_other_thumbnail_handler(user, classes, &system_prefix)? {
        return Ok(false);
    }
    let Some(prog_id) = active_prog_id(user, classes, extension)? else {
        return Ok(false);
    };
    if has_other_thumbnail_handler(user, classes, &prog_id)? {
        return Ok(false);
    }
    is_readest_prog_id(user, classes, &prog_id)
}

fn write_user_slot(
    user: &RegKey,
    user_slot: String,
    registrations: &mut Vec<RollbackEntry>,
) -> io::Result<()> {
    let (key, disposition) = user.create_subkey(&user_slot)?;
    let previous = match key.get_raw_value("") {
        Ok(value) => Some(value),
        Err(err) if err.kind() == io::ErrorKind::NotFound => None,
        Err(err) => return Err(err),
    };
    let write = key.set_value("", &PROVIDER);
    registrations.push((user_slot, key, previous, disposition == REG_CREATED_NEW_KEY));
    write
}

fn remove_user_slot(
    user: &RegKey,
    user_slot: String,
    registrations: &mut Vec<RollbackEntry>,
) -> io::Result<()> {
    let key = user.open_subkey_with_flags(&user_slot, KEY_READ | KEY_WRITE)?;
    let previous = key.get_raw_value("")?;
    let removal = (|| {
        key.delete_value("")?;
        // Preserve any unrelated metadata/subkeys left in the handler slot.
        let info = key.query_info()?;
        if info.values == 0 && info.sub_keys == 0 {
            user.delete_subkey(&user_slot)?;
        }
        Ok::<(), io::Error>(())
    })();
    registrations.push((user_slot, key, Some(previous), false));
    removal
}

fn set_enabled(user: &RegKey, classes: &RegKey, enabled: bool) -> io::Result<()> {
    if enabled {
        let dll = handler(classes, &format!(r"CLSID\{PROVIDER}\InprocServer32"))?;
        if !dll.is_some_and(|path| Path::new(&path).is_file()) {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "Explorer thumbnails require an installed Readest thumbnail provider. Install or repair Readest using the Windows installer.",
            ));
        }
    }

    let mut registrations = Vec::new();
    let result = (|| {
        for extension in EXTENSIONS {
            let slot = format!(r".{extension}\ShellEx\{THUMBNAIL_HANDLER}");
            let user_slot = format!(r"Software\Classes\{slot}");
            let own_handler = handler(user, &user_slot)?;
            let owns_slot = own_handler
                .as_deref()
                .is_some_and(|value| value.eq_ignore_ascii_case(PROVIDER));
            if enabled {
                if can_claim_extension(user, classes, extension)? {
                    write_user_slot(user, user_slot, &mut registrations)?;
                } else if owns_slot {
                    // Clean up stale Readest slots that would otherwise shadow another handler.
                    remove_user_slot(user, user_slot, &mut registrations)?;
                }
            } else if owns_slot {
                remove_user_slot(user, user_slot, &mut registrations)?;
            }
        }

        for extension in OPEN_WITH_EXTENSIONS {
            let prog_id = format!("Readest.{extension}");
            let slot = format!(r"{prog_id}\ShellEx\{THUMBNAIL_HANDLER}");
            let user_slot = format!(r"Software\Classes\{slot}");
            let own_handler = handler(user, &user_slot)?;
            let owns_slot = own_handler
                .as_deref()
                .is_some_and(|value| value.eq_ignore_ascii_case(PROVIDER));
            if enabled {
                let prog_id_exists = classes.open_subkey(&prog_id).is_ok()
                    || user
                        .open_subkey(format!(r"Software\Classes\{prog_id}"))
                        .is_ok();
                if prog_id_exists && !has_other_thumbnail_handler(user, classes, &prog_id)? {
                    write_user_slot(user, user_slot, &mut registrations)?;
                }
            } else if owns_slot {
                remove_user_slot(user, user_slot, &mut registrations)?;
            }
        }

        user.create_subkey(PREFERENCE_KEY)?
            .0
            .set_value(PREFERENCE_VALUE, &u32::from(enabled))
    })();
    if let Err(err) = result {
        let mut rollback_error = None;
        for (path, key, previous, created) in registrations.into_iter().rev() {
            let restored = match previous {
                Some(value) => {
                    drop(key);
                    user.create_subkey(&path)
                        .and_then(|(key, _)| key.set_raw_value("", &value))
                }
                None => match key.delete_value("") {
                    Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                    result => result,
                },
            }
            .and_then(|()| {
                if created {
                    user.delete_subkey(&path)?;
                }
                Ok(())
            });
            if let Err(err) = restored {
                rollback_error = Some(err);
            }
        }
        return Err(match rollback_error {
            Some(rollback) => {
                io::Error::other(format!("{err}; thumbnail rollback failed: {rollback}"))
            }
            None => err,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use winreg::enums::{HKEY_CURRENT_USER, REG_DWORD};

    const OTHER_PROVIDER: &str = "{00000000-0000-0000-0000-000000000001}";
    const CBX_SHELL: &str = "{9E6ECB90-5A61-42BD-B851-D3297D9C7F39}";
    const PREVIEW_HANDLER: &str = "{8895b1c6-b41f-4c1c-a562-0d564250836f}";

    struct Registry {
        path: String,
        user: RegKey,
        classes: RegKey,
    }

    impl Registry {
        fn new() -> Self {
            static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
            let path = format!(
                r"Software\ReadestThumbnailTests\{}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            );
            let (root, _) = RegKey::predef(HKEY_CURRENT_USER)
                .create_subkey(&path)
                .unwrap();
            let (user, _) = root.create_subkey("User").unwrap();
            let (classes, _) = root.create_subkey("MergedClasses").unwrap();
            Self {
                path,
                user,
                classes,
            }
        }

        fn install(&self) {
            // A real existing file stands in for the installer-owned DLL.
            self.classes
                .create_subkey(format!(r"CLSID\{PROVIDER}\InprocServer32"))
                .unwrap()
                .0
                .set_value("", &std::env::current_exe().unwrap().to_str().unwrap())
                .unwrap();
        }

        fn associate_prog_id(&self, extension: &str, prog_id: &str, command: &str) {
            self.classes
                .create_subkey(format!(".{extension}"))
                .unwrap()
                .0
                .set_value("", &prog_id)
                .unwrap();
            self.classes
                .create_subkey(format!(r"{prog_id}\shell\open\command"))
                .unwrap()
                .0
                .set_value("", &command)
                .unwrap();
        }

        fn associate_with_readest(&self, extension: &str) {
            let prog_id = format!("{} Document", extension.to_ascii_uppercase());
            self.associate_prog_id(
                extension,
                &prog_id,
                r#""C:\Program Files\Readest\readest.exe" "%1""#,
            );
        }

        fn slot(extension: &str) -> String {
            format!(r".{extension}\ShellEx\{THUMBNAIL_HANDLER}")
        }

        fn user_handler(&self, extension: &str) -> Option<String> {
            self.user
                .open_subkey(format!(r"Software\Classes\{}", Self::slot(extension)))
                .and_then(|key| key.get_value(""))
                .ok()
        }

        fn user_prog_id_handler(&self, prog_id: &str) -> Option<String> {
            self.user
                .open_subkey(format!(
                    r"Software\Classes\{prog_id}\ShellEx\{THUMBNAIL_HANDLER}"
                ))
                .and_then(|key| key.get_value(""))
                .ok()
        }

        fn preference(&self) -> Option<u32> {
            self.user
                .open_subkey(PREFERENCE_KEY)
                .and_then(|key| key.get_value(PREFERENCE_VALUE))
                .ok()
        }
    }

    impl Drop for Registry {
        fn drop(&mut self) {
            RegKey::predef(HKEY_CURRENT_USER)
                .delete_subkey_all(&self.path)
                .unwrap();
        }
    }

    #[test]
    fn preference_defaults_off_and_only_dword_one_is_enabled() {
        let registry = Registry::new();
        assert!(!get_enabled(&registry.user).unwrap());
        assert!(
            registry.user.open_subkey(PREFERENCE_KEY).is_err(),
            "reading must not write a preference"
        );
        let key = registry.user.create_subkey(PREFERENCE_KEY).unwrap().0;
        for (value, expected) in [(0_u32, false), (1, true), (2, false)] {
            key.set_value(PREFERENCE_VALUE, &value).unwrap();
            assert_eq!(
                get_enabled(&registry.user).unwrap(),
                expected,
                "DWORD {value}"
            );
        }
        key.set_value(PREFERENCE_VALUE, &"1").unwrap();
        assert!(
            get_enabled(&registry.user).is_err(),
            "invalid registry types must not be treated as enabled"
        );
    }

    #[test]
    fn enable_registers_all_free_extensions_and_persists_dword() {
        let registry = Registry::new();
        registry.install();
        for extension in EXTENSIONS {
            registry.associate_with_readest(extension);
        }
        // Cover absent keys, absent default values, empty values and our CLSID.
        registry
            .classes
            .create_subkey(Registry::slot("mobi"))
            .unwrap();
        registry
            .classes
            .create_subkey(Registry::slot("azw"))
            .unwrap()
            .0
            .set_value("", &"")
            .unwrap();
        registry
            .classes
            .create_subkey(Registry::slot("azw3"))
            .unwrap()
            .0
            .set_value("", &PROVIDER.to_lowercase())
            .unwrap();
        set_enabled(&registry.user, &registry.classes, true).unwrap();
        for extension in EXTENSIONS {
            assert_eq!(
                registry.user_handler(extension).as_deref(),
                Some(PROVIDER),
                "missing .{extension} registration"
            );
        }
        assert!(get_enabled(&registry.user).unwrap());
        let key = registry.user.open_subkey(PREFERENCE_KEY).unwrap();
        assert_eq!(
            key.get_raw_value(PREFERENCE_VALUE).unwrap().vtype,
            REG_DWORD
        );
        set_enabled(&registry.user, &registry.classes, true).unwrap();
    }

    #[test]
    fn enable_preserves_other_providers_and_preview_slots() {
        let registry = Registry::new();
        registry.install();
        for extension in EXTENSIONS {
            registry.associate_with_readest(extension);
        }
        registry
            .classes
            .create_subkey(Registry::slot("pdf"))
            .unwrap()
            .0
            .set_value("", &OTHER_PROVIDER)
            .unwrap();
        let user_slot = format!(r"Software\Classes\{}", Registry::slot("cbz"));
        registry
            .user
            .create_subkey(&user_slot)
            .unwrap()
            .0
            .set_value("", &OTHER_PROVIDER)
            .unwrap();
        let preview = format!(r"Software\Classes\.epub\ShellEx\{PREVIEW_HANDLER}");
        registry
            .user
            .create_subkey(&preview)
            .unwrap()
            .0
            .set_value("", &PROVIDER)
            .unwrap();
        set_enabled(&registry.user, &registry.classes, true).unwrap();
        assert_eq!(
            registry.user_handler("pdf"),
            None,
            "must not shadow a merged provider"
        );
        assert_eq!(
            registry.user_handler("cbz").as_deref(),
            Some(OTHER_PROVIDER)
        );
        assert_eq!(
            registry
                .classes
                .open_subkey(Registry::slot("pdf"))
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            OTHER_PROVIDER
        );
        assert_eq!(
            registry
                .user
                .open_subkey(preview)
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            PROVIDER
        );
        assert_eq!(registry.user_handler("epub").as_deref(), Some(PROVIDER));
    }

    #[test]
    fn enable_skips_extract_image_prog_id_and_non_readest_defaults() {
        let registry = Registry::new();
        registry.install();

        // .epub: UserChoice is stale AppX, UserChoiceLatest points to Readest's ProgID.
        registry.associate_with_readest("epub");
        registry
            .user
            .create_subkey(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.epub\UserChoice",
            )
            .unwrap()
            .0
            .set_value("ProgId", &"AppXvepbp3z66accmsd0x877zbbxjctkpr6t")
            .unwrap();
        registry
            .user
            .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.epub\UserChoiceLatest\ProgId")
            .unwrap()
            .0
            .set_value("ProgId", &"EPUB Document")
            .unwrap();

        // .cbz: Readest is associated via OpenWithProgids, OpenComic is default, CBX Shell uses IExtractImage.
        registry.associate_prog_id(
            "cbz",
            "cbz",
            r#""C:\Program Files\opencomic\opencomic.exe" "%1""#,
        );
        registry
            .classes
            .create_subkey(format!(r".cbz\ShellEx\{EXTRACT_IMAGE_HANDLER}"))
            .unwrap()
            .0
            .set_value("", &CBX_SHELL)
            .unwrap();
        // Stale Readest registration from an earlier version must be cleaned up.
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("cbz")))
            .unwrap()
            .0
            .set_value("", &PROVIDER)
            .unwrap();

        // .cbr: Readest has an association, but SystemFileAssociations holds CBX Shell.
        registry.associate_with_readest("cbr");
        registry
            .classes
            .create_subkey(format!(
                r"SystemFileAssociations\.cbr\ShellEx\{EXTRACT_IMAGE_HANDLER}"
            ))
            .unwrap()
            .0
            .set_value("", &CBX_SHELL)
            .unwrap();

        // .mobi: ProgID itself holds another thumbnail provider.
        registry.associate_with_readest("mobi");
        registry
            .classes
            .create_subkey(format!(r"MOBI Document\ShellEx\{THUMBNAIL_HANDLER}"))
            .unwrap()
            .0
            .set_value("", &OTHER_PROVIDER)
            .unwrap();

        // .pdf: Edge is default (via UserChoiceLatest), no .pdf ShellEx thumbnail slot.
        registry
            .classes
            .create_subkey(r"MSEdgePDF\shell\open\command")
            .unwrap()
            .0
            .set_value(
                "",
                &r#""C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" "%1""#,
            )
            .unwrap();
        registry
            .user
            .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.pdf\UserChoiceLatest\ProgId")
            .unwrap()
            .0
            .set_value("ProgId", &"MSEdgePDF")
            .unwrap();

        // .kf8: unassociated anywhere.
        set_enabled(&registry.user, &registry.classes, true).unwrap();

        assert_eq!(registry.user_handler("epub").as_deref(), Some(PROVIDER));
        assert_eq!(registry.user_handler("cbz"), None);
        assert_eq!(registry.user_handler("cbr"), None);
        assert_eq!(registry.user_handler("mobi"), None);
        assert_eq!(registry.user_handler("pdf"), None);
        assert_eq!(registry.user_handler("kf8"), None);
    }

    #[test]
    fn enable_and_disable_manage_readest_open_with_prog_ids() {
        let registry = Registry::new();
        registry.install();
        registry.associate_prog_id(
            "cbz",
            "cbz",
            r#""C:\Program Files\opencomic\opencomic.exe" "%1""#,
        );
        registry.associate_prog_id("pdf", "MSEdgePDF", r#""C:\msedge.exe" "%1""#);
        for prog_id in ["Readest.cbz", "Readest.pdf", "Readest.md"] {
            registry
                .classes
                .create_subkey(format!(r"{prog_id}\shell\open\command"))
                .unwrap()
                .0
                .set_value("", &r#""C:\Program Files\Readest\readest.exe" "%1""#)
                .unwrap();
        }

        set_enabled(&registry.user, &registry.classes, true).unwrap();
        assert_eq!(registry.user_handler("cbz"), None);
        assert_eq!(registry.user_handler("pdf"), None);
        assert_eq!(registry.user_prog_id_handler("Readest.md"), None);
        assert_eq!(
            registry.user_prog_id_handler("Readest.cbz").as_deref(),
            Some(PROVIDER)
        );
        assert_eq!(
            registry.user_prog_id_handler("Readest.pdf").as_deref(),
            Some(PROVIDER)
        );

        set_enabled(&registry.user, &registry.classes, false).unwrap();
        assert_eq!(registry.user_prog_id_handler("Readest.cbz"), None);
        assert_eq!(registry.user_prog_id_handler("Readest.pdf"), None);
    }

    #[test]
    fn disable_removes_only_our_user_slots_without_installation() {
        let registry = Registry::new();
        for extension in EXTENSIONS {
            registry
                .user
                .create_subkey(format!(r"Software\Classes\{}", Registry::slot(extension)))
                .unwrap()
                .0
                .set_value("", &PROVIDER.to_lowercase())
                .unwrap();
        }
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("pdf")))
            .unwrap()
            .0
            .set_value("", &OTHER_PROVIDER)
            .unwrap();
        registry
            .classes
            .create_subkey(Registry::slot("epub"))
            .unwrap()
            .0
            .set_value("", &PROVIDER)
            .unwrap();
        let preview = format!(r"Software\Classes\.epub\ShellEx\{PREVIEW_HANDLER}");
        registry
            .user
            .create_subkey(&preview)
            .unwrap()
            .0
            .set_value("", &PROVIDER)
            .unwrap();
        set_enabled(&registry.user, &registry.classes, false).unwrap();
        for extension in EXTENSIONS.into_iter().filter(|ext| *ext != "pdf") {
            assert!(
                registry
                    .user
                    .open_subkey(format!(r"Software\Classes\{}", Registry::slot(extension)))
                    .is_err(),
                "own .{extension} slot must be removed"
            );
        }
        assert_eq!(
            registry.user_handler("pdf").as_deref(),
            Some(OTHER_PROVIDER)
        );
        assert_eq!(
            registry
                .classes
                .open_subkey(Registry::slot("epub"))
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            PROVIDER
        );
        assert_eq!(
            registry
                .user
                .open_subkey(preview)
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            PROVIDER
        );
        assert_eq!(registry.preference(), Some(0));
        set_enabled(&registry.user, &registry.classes, false).unwrap();
    }

    #[test]
    fn enable_requires_registered_existing_dll_and_does_not_write_on_failure() {
        let registry = Registry::new();
        assert!(
            set_enabled(&registry.user, &registry.classes, true).is_err(),
            "portable app must not silently enable thumbnails"
        );
        registry
            .classes
            .create_subkey(format!(r"CLSID\{PROVIDER}\InprocServer32"))
            .unwrap()
            .0
            .set_value("", &r"C:\missing-readest-thumbnail.dll")
            .unwrap();
        assert!(
            set_enabled(&registry.user, &registry.classes, true).is_err(),
            "missing installed DLL must fail"
        );
        assert_eq!(registry.preference(), None);
        assert_eq!(registry.user_handler("epub"), None);
    }

    #[test]
    fn failed_registry_mutation_keeps_previous_preference() {
        let registry = Registry::new();
        registry.install();
        for extension in EXTENSIONS {
            registry.associate_with_readest(extension);
        }
        registry
            .user
            .create_subkey(PREFERENCE_KEY)
            .unwrap()
            .0
            .set_value(PREFERENCE_VALUE, &0_u32)
            .unwrap();
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("mobi")))
            .unwrap()
            .0
            .set_value("", &"")
            .unwrap();
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("azw")))
            .unwrap()
            .0
            .set_value("", &PROVIDER.to_lowercase())
            .unwrap();
        let metadata = registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("kf8")))
            .unwrap()
            .0;
        metadata.set_value("Unrelated", &"preserve me").unwrap();
        // Make .cbz ineligible with a stale Readest slot so rollback of stale removal is also tested.
        registry
            .classes
            .create_subkey(format!(r".cbz\ShellEx\{EXTRACT_IMAGE_HANDLER}"))
            .unwrap()
            .0
            .set_value("", &CBX_SHELL)
            .unwrap();
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("cbz")))
            .unwrap()
            .0
            .set_value("", &PROVIDER)
            .unwrap();
        registry
            .classes
            .create_subkey(Registry::slot("pdf"))
            .unwrap()
            .0
            .set_value("", &42_u32)
            .unwrap();
        assert!(
            set_enabled(&registry.user, &registry.classes, true).is_err(),
            "invalid handler data must fail without replacing it"
        );
        assert_eq!(
            registry.preference(),
            Some(0),
            "preference must be written after registry mutations succeed"
        );
        assert_eq!(registry.user_handler("pdf"), None);
        for extension in EXTENSIONS {
            let previous = match extension {
                "mobi" => Some(String::new()),
                "azw" | "cbz" => Some(PROVIDER.to_lowercase()),
                _ => None,
            };
            assert_eq!(
                registry
                    .user_handler(extension)
                    .map(|v| v.to_ascii_lowercase()),
                previous.map(|v| v.to_ascii_lowercase()),
                "failed enable must restore .{extension} registration"
            );
        }
        assert_eq!(
            metadata.get_value::<String, _>("Unrelated").unwrap(),
            "preserve me"
        );
        registry
            .user
            .create_subkey(PREFERENCE_KEY)
            .unwrap()
            .0
            .set_value(PREFERENCE_VALUE, &1_u32)
            .unwrap();
        registry
            .user
            .create_subkey(format!(r"Software\Classes\{}", Registry::slot("pdf")))
            .unwrap()
            .0
            .set_value("", &42_u32)
            .unwrap();
        assert!(set_enabled(&registry.user, &registry.classes, false).is_err());
        assert_eq!(
            registry.preference(),
            Some(1),
            "a failed disable must retain the preference too"
        );
        assert_eq!(
            registry.user_handler("azw"),
            Some(PROVIDER.to_lowercase()),
            "failed disable must recreate a removed slot with its original value"
        );
    }
}
