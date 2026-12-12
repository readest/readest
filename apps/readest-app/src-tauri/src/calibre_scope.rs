use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

pub(crate) const NOT_AUTHORIZED: &str = "CALIBRE_LIBRARY_NOT_AUTHORIZED";

#[derive(Default)]
pub(crate) struct CalibreScope(Mutex<Authorization>);

#[derive(Default)]
struct Authorization {
    catalog: Option<PathBuf>,
    revision: u64,
}

pub(crate) fn canonical_catalog(path: &Path) -> Option<PathBuf> {
    if path.file_name()? != "metadata.db"
        || !path.is_absolute()
        || path.components().any(|c| c == Component::ParentDir)
        || !fs::symlink_metadata(path).ok()?.is_file()
    {
        return None;
    }
    let parent = path.parent()?.canonicalize().ok()?;
    let catalog = path.canonicalize().ok()?;
    (catalog.parent()? == parent && catalog.file_name()? == "metadata.db").then_some(catalog)
}

impl CalibreScope {
    pub(crate) fn revision(&self) -> Result<u64, &'static str> {
        Ok(self.0.lock().map_err(|_| NOT_AUTHORIZED)?.revision)
    }

    pub(crate) fn grant(
        &self,
        revision: u64,
        requested: &Path,
        picked: &Path,
    ) -> Result<bool, &'static str> {
        let Some(catalog) = canonical_catalog(&picked.join("metadata.db")) else {
            return Ok(false);
        };
        let mut current = self.0.lock().map_err(|_| NOT_AUTHORIZED)?;
        if revision != current.revision || catalog != requested {
            return Ok(false);
        }
        current.catalog = Some(catalog);
        Ok(true)
    }

    pub(crate) fn revoke(&self) -> Result<(), &'static str> {
        let mut current = self.0.lock().map_err(|_| NOT_AUTHORIZED)?;
        current.catalog = None;
        current.revision = current.revision.wrapping_add(1);
        Ok(())
    }

    pub(crate) fn with_catalog<T>(
        &self,
        path: &Path,
        operation: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let catalog = canonical_catalog(path).ok_or(NOT_AUTHORIZED)?;
        let current = self.0.lock().map_err(|_| NOT_AUTHORIZED)?;
        if current.catalog.as_deref() != Some(&catalog) {
            return Err(NOT_AUTHORIZED.into());
        }
        // Keep the grant stable until the synchronous file/SQLite operation ends.
        operation(&catalog)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = std::env::temp_dir().join(format!(
                "readest-calibre-scope-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            for name in ["selected", "other"] {
                let directory = root.join(name);
                fs::create_dir_all(&directory).unwrap();
                fs::write(directory.join("metadata.db"), []).unwrap();
            }
            Self(root)
        }

        fn catalog(&self, name: &str) -> PathBuf {
            self.0.join(name).join("metadata.db")
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_require_the_exact_catalog_chosen_in_the_picker() {
        let fixture = Fixture::new();
        let scope = CalibreScope::default();
        let selected = fixture.catalog("selected");
        let other = fixture.catalog("other");
        assert_eq!(
            scope.with_catalog(&selected, |_| Ok(())),
            Err(NOT_AUTHORIZED.into())
        );
        let canonical = canonical_catalog(&selected).unwrap();
        let revision = scope.revision().unwrap();
        assert!(!scope
            .grant(revision, &canonical, other.parent().unwrap())
            .unwrap());
        assert!(scope
            .grant(revision, &canonical, selected.parent().unwrap())
            .unwrap());
        assert!(scope.with_catalog(&selected, |_| Ok(())).is_ok());
        assert_eq!(
            scope.with_catalog(&other, |_| Ok(())),
            Err(NOT_AUTHORIZED.into())
        );
        assert_eq!(
            scope.with_catalog(&selected.with_file_name("other.db"), |_| Ok(())),
            Err(NOT_AUTHORIZED.into())
        );
    }

    #[test]
    fn replacing_or_revoking_the_grant_rejects_stale_requests() {
        let fixture = Fixture::new();
        let scope = CalibreScope::default();
        let selected = fixture.catalog("selected");
        let other = fixture.catalog("other");
        let canonical_selected = canonical_catalog(&selected).unwrap();
        let canonical_other = canonical_catalog(&other).unwrap();
        let revision = scope.revision().unwrap();
        assert!(scope
            .grant(revision, &canonical_selected, selected.parent().unwrap())
            .unwrap());
        assert!(scope
            .grant(revision, &canonical_other, other.parent().unwrap())
            .unwrap());
        assert_eq!(
            scope.with_catalog(&selected, |_| Ok(())),
            Err(NOT_AUTHORIZED.into())
        );
        scope.revoke().unwrap();
        assert!(!scope
            .grant(revision, &canonical_other, other.parent().unwrap())
            .unwrap());
        assert_eq!(
            scope.with_catalog(&other, |_| Ok(())),
            Err(NOT_AUTHORIZED.into())
        );
    }
}
