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
/// The classes that open files in Readest, with the extensions they serve.
/// Explorer asks a file's active class before its extension, so a handler here
/// runs only while Readest is the default app. On an extension it would also hide
/// the handlers of whichever other app is the default (#10210).
const CLASSES: [(&str, &[&str]); 9] = [
    ("EPUB Document", &["epub"]),
    ("MOBI Document", &["mobi"]),
    ("AZW Document", &["azw", "azw3"]),
    ("FB2 Document", &["fb2"]),
    ("Readest.pdf", &["pdf"]),
    ("Readest.cbz", &["cbz"]),
    // Earlier versions' classes, still the saved choice of some users (#8294).
    ("PDF Document", &["pdf"]),
    ("CBZ Archive", &["cbz"]),
    // Readest picked by browsing to it, the only way to open .kf8 and .cbr with it.
    (r"Applications\readest.exe", &["kf8", "cbr"]),
];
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

fn handler(root: &RegKey, path: &str) -> io::Result<Option<String>> {
    match root.open_subkey(path).and_then(|key| key.get_value("")) {
        Ok(value) => Ok(Some(value)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn user_slot(key: &str) -> String {
    format!(r"Software\Classes\{key}\ShellEx\{THUMBNAIL_HANDLER}")
}

/// Whether `class` opens files in Readest and no other app has a thumbnail handler
/// for its extensions. Remove our own handlers from HKCU first: in HKCR they hide
/// another app's in HKLM.
fn can_register(
    user: &RegKey,
    classes: &RegKey,
    class: &str,
    extensions: &[&str],
) -> io::Result<bool> {
    let command = handler(classes, &format!(r"{class}\shell\open\command"))?;
    if !command.is_some_and(|command| command.to_lowercase().contains("readest")) {
        return Ok(false);
    }
    let mut keys = vec![class.to_string()];
    for extension in extensions {
        keys.push(format!(".{extension}"));
        keys.push(format!(r"SystemFileAssociations\.{extension}"));
    }
    for key in keys {
        for guid in [THUMBNAIL_HANDLER, EXTRACT_IMAGE_HANDLER] {
            let slot = format!(r"{key}\ShellEx\{guid}");
            // HKCR is merged. Check HKCU too, for isolated test roots.
            let existing =
                handler(user, &format!(r"Software\Classes\{slot}"))?.or(handler(classes, &slot)?);
            if existing.is_some_and(|v| !v.is_empty() && !v.eq_ignore_ascii_case(PROVIDER)) {
                return Ok(false);
            }
        }
    }
    Ok(true)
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
        // Earlier versions registered on the extensions.
        let extensions = EXTENSIONS.map(|extension| format!(".{extension}"));
        let class_names = CLASSES.map(|(class, _)| class.to_string());
        for key in extensions.iter().chain(&class_names) {
            let slot = user_slot(key);
            if handler(user, &slot)?.is_some_and(|value| value.eq_ignore_ascii_case(PROVIDER)) {
                remove_user_slot(user, slot, &mut registrations)?;
            }
        }
        if enabled {
            for (class, extensions) in CLASSES {
                if can_register(user, classes, class, extensions)? {
                    write_user_slot(user, user_slot(class), &mut registrations)?;
                }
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

        fn set_class_value(&self, path: &str, value: &str) {
            let (key, _) = self.classes.create_subkey(path).unwrap();
            key.set_value("", &value).unwrap();
        }

        fn associate(&self, class: &str, exe: &str) {
            let command = format!(r#""C:\Program Files\{exe}" "%1""#);
            self.set_class_value(&format!(r"{class}\shell\open\command"), &command);
        }

        fn associate_all_with_readest(&self) {
            for (class, _) in CLASSES {
                self.associate(class, r"Readest\readest.exe");
            }
        }

        fn set_user_slot(&self, key: &str, value: &str) {
            let (slot, _) = self.user.create_subkey(user_slot(key)).unwrap();
            slot.set_value("", &value).unwrap();
        }

        fn user_handler(&self, key: &str) -> Option<String> {
            handler(&self.user, &user_slot(key)).unwrap()
        }

        fn registered_classes(&self) -> Vec<&'static str> {
            let names = CLASSES.map(|(class, _)| class);
            names
                .into_iter()
                .filter(|class| self.user_handler(class).as_deref() == Some(PROVIDER))
                .collect()
        }

        fn has_extension_handler(&self) -> bool {
            EXTENSIONS
                .iter()
                .any(|extension| self.user_handler(&format!(".{extension}")).is_some())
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
    fn enable_registers_on_readest_classes_and_never_on_an_extension() {
        let registry = Registry::new();
        registry.install();
        registry.associate_all_with_readest();
        // Empty handlers and our own count as free.
        registry.set_class_value(&format!(r".mobi\ShellEx\{THUMBNAIL_HANDLER}"), "");
        registry.set_class_value(
            &format!(r".azw3\ShellEx\{THUMBNAIL_HANDLER}"),
            &PROVIDER.to_lowercase(),
        );
        // Another app is the default for .pdf: Readest's class waits for the user to
        // choose it, and .pdf itself keeps working in that app.
        registry.set_class_value(".pdf", "MSEdgePDF");
        for _ in 0..2 {
            set_enabled(&registry.user, &registry.classes, true).unwrap();
            assert!(
                !registry.has_extension_handler(),
                "a handler on an extension hides other apps' handlers"
            );
            assert_eq!(
                registry.registered_classes(),
                CLASSES.map(|(class, _)| class)
            );
        }
        assert!(get_enabled(&registry.user).unwrap());
        let key = registry.user.open_subkey(PREFERENCE_KEY).unwrap();
        assert_eq!(
            key.get_raw_value(PREFERENCE_VALUE).unwrap().vtype,
            REG_DWORD
        );
    }

    #[test]
    fn enable_moves_the_handlers_earlier_versions_put_on_extensions() {
        let registry = Registry::new();
        registry.install();
        registry.associate_all_with_readest();
        for extension in EXTENSIONS {
            registry.set_user_slot(&format!(".{extension}"), PROVIDER);
        }
        set_enabled(&registry.user, &registry.classes, true).unwrap();
        assert!(!registry.has_extension_handler());
        assert_eq!(
            registry.registered_classes(),
            CLASSES.map(|(class, _)| class)
        );
    }

    #[test]
    fn enable_skips_classes_of_other_apps_and_missing_classes() {
        let registry = Registry::new();
        registry.install();
        registry.associate("EPUB Document", r"Other\other.exe");
        registry.associate("Readest.cbz", r"Readest\readest.exe");
        set_enabled(&registry.user, &registry.classes, true).unwrap();
        assert_eq!(registry.registered_classes(), ["Readest.cbz"]);
    }

    #[test]
    fn enable_preserves_other_apps_handlers() {
        let registry = Registry::new();
        registry.install();
        registry.associate_all_with_readest();
        // On the extension, for all users and for this one, as either interface.
        registry.set_class_value(
            &format!(r".pdf\ShellEx\{THUMBNAIL_HANDLER}"),
            OTHER_PROVIDER,
        );
        registry.set_class_value(&format!(r".cbz\ShellEx\{EXTRACT_IMAGE_HANDLER}"), CBX_SHELL);
        registry.set_user_slot(".epub", OTHER_PROVIDER);
        // On the system's key for the extension, and on Readest's class.
        registry.set_class_value(
            &format!(r"SystemFileAssociations\.azw3\ShellEx\{EXTRACT_IMAGE_HANDLER}"),
            OTHER_PROVIDER,
        );
        registry.set_class_value(
            &format!(r"FB2 Document\ShellEx\{THUMBNAIL_HANDLER}"),
            OTHER_PROVIDER,
        );
        let preview = format!(r"Software\Classes\.epub\ShellEx\{PREVIEW_HANDLER}");
        let (key, _) = registry.user.create_subkey(&preview).unwrap();
        key.set_value("", &PROVIDER).unwrap();

        set_enabled(&registry.user, &registry.classes, true).unwrap();
        assert_eq!(
            registry.registered_classes(),
            ["MOBI Document", r"Applications\readest.exe"]
        );
        assert_eq!(
            registry.user_handler(".epub").as_deref(),
            Some(OTHER_PROVIDER)
        );
        assert_eq!(
            handler(&registry.user, &preview).unwrap().as_deref(),
            Some(PROVIDER)
        );
    }

    #[test]
    fn disable_removes_only_our_user_slots_without_installation() {
        let registry = Registry::new();
        let extensions = EXTENSIONS.map(|extension| format!(".{extension}"));
        let classes = CLASSES.map(|(class, _)| class.to_string());
        for key in extensions.iter().chain(&classes) {
            registry.set_user_slot(key, &PROVIDER.to_lowercase());
        }
        registry.set_user_slot(".pdf", OTHER_PROVIDER);
        let machine = format!(r".epub\ShellEx\{THUMBNAIL_HANDLER}");
        registry.set_class_value(&machine, PROVIDER);
        let preview = format!(r"Software\Classes\.epub\ShellEx\{PREVIEW_HANDLER}");
        let (key, _) = registry.user.create_subkey(&preview).unwrap();
        key.set_value("", &PROVIDER).unwrap();

        for _ in 0..2 {
            set_enabled(&registry.user, &registry.classes, false).unwrap();
            for key in extensions
                .iter()
                .chain(&classes)
                .filter(|key| *key != ".pdf")
            {
                assert!(
                    registry.user.open_subkey(user_slot(key)).is_err(),
                    "own {key} slot must be removed"
                );
            }
            assert_eq!(registry.preference(), Some(0));
        }
        assert_eq!(
            registry.user_handler(".pdf").as_deref(),
            Some(OTHER_PROVIDER)
        );
        assert_eq!(
            handler(&registry.classes, &machine).unwrap().as_deref(),
            Some(PROVIDER)
        );
        assert_eq!(
            handler(&registry.user, &preview).unwrap().as_deref(),
            Some(PROVIDER)
        );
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
        assert!(registry.registered_classes().is_empty());
    }

    #[test]
    fn failed_registry_mutation_keeps_previous_preference() {
        let registry = Registry::new();
        registry.install();
        registry.associate_all_with_readest();
        let (preference, _) = registry.user.create_subkey(PREFERENCE_KEY).unwrap();
        preference.set_value(PREFERENCE_VALUE, &0_u32).unwrap();
        registry.set_user_slot(".azw", &PROVIDER.to_lowercase());
        registry.set_user_slot("MOBI Document", "");
        let (metadata, _) = registry
            .user
            .create_subkey(user_slot("FB2 Document"))
            .unwrap();
        metadata.set_value("Unrelated", &"preserve me").unwrap();
        let (invalid, _) = registry
            .classes
            .create_subkey(format!(r".pdf\ShellEx\{THUMBNAIL_HANDLER}"))
            .unwrap();
        invalid.set_value("", &42_u32).unwrap();
        assert!(
            set_enabled(&registry.user, &registry.classes, true).is_err(),
            "invalid handler data must fail without replacing it"
        );
        assert_eq!(
            registry.preference(),
            Some(0),
            "preference must be written after registry mutations succeed"
        );
        assert_eq!(
            registry.user_handler(".azw"),
            Some(PROVIDER.to_lowercase()),
            "failed enable must restore the handler it moved"
        );
        assert_eq!(registry.user_handler("MOBI Document").as_deref(), Some(""));
        assert!(
            registry.registered_classes().is_empty(),
            "failed enable must remove the handlers it added"
        );
        assert_eq!(
            metadata.get_value::<String, _>("Unrelated").unwrap(),
            "preserve me"
        );

        preference.set_value(PREFERENCE_VALUE, &1_u32).unwrap();
        let (invalid, _) = registry.user.create_subkey(user_slot(".pdf")).unwrap();
        invalid.set_value("", &42_u32).unwrap();
        assert!(set_enabled(&registry.user, &registry.classes, false).is_err());
        assert_eq!(
            registry.preference(),
            Some(1),
            "a failed disable must retain the preference too"
        );
        assert_eq!(
            registry.user_handler(".azw"),
            Some(PROVIDER.to_lowercase()),
            "failed disable must recreate a removed slot with its original value"
        );
    }
}
