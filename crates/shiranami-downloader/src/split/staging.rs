//! The private folder a long download is worked on in.
//!
//! Never inside the downloads folder: a library scan reads that at any moment,
//! and would import a half-cut mix. [`super::publish`] moves the finished songs.
//!
//! # What is left behind, and whose it is
//!
//! A work folder is deleted when its run ends. An app that is killed, or a
//! power cut, skips that, so [`sweep`] clears up later. Two copies of the app
//! share the parent folder (a development build beside the installed one), so
//! every work folder holds a file its run keeps locked. The system drops the
//! lock with the process, however that ends: a folder whose lock is free has no
//! run any more.

use std::fs::{File, TryLockError};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::error::{DownloaderError, Result};

/// The folder every work folder is made in, under the system's temporary one.
const PARENT: &str = "shiranami-downloads";

/// The file inside a work folder that its run keeps locked.
const OWNER: &str = ".owner";

/// A work folder younger than this may be about to get its lock.
const JUST_MADE: Duration = Duration::from_secs(10);

/// On a disk without file locks only age can tell, and no run takes this long.
const NO_LONGER_RUNNING: Duration = Duration::from_secs(24 * 60 * 60);

/// How long to keep trying to delete a work folder. Windows refuses while a
/// file in it is open, and a killed program takes a moment to let go.
const DELETE_FOR: Duration = Duration::from_secs(10);
const DELETE_EVERY: Duration = Duration::from_millis(200);

/// A work folder, deleted with everything in it when dropped.
///
/// Dropping covers success, failure, cancellation and a task aborted midway
/// alike, so no path can forget.
pub struct Staging {
    path: PathBuf,
    /// Locked until this is dropped. `None` only while dropping.
    owner: Option<File>,
}

impl Staging {
    /// Make an empty one, and clear what earlier runs left behind.
    ///
    /// # Errors
    ///
    /// When it cannot be created.
    pub async fn create() -> Result<Self> {
        sweep().await;
        Self::create_in(&parent())
    }

    fn create_in(parent: &Path) -> Result<Self> {
        let path = parent.join(uuid::Uuid::new_v4().to_string());
        let owner = std::fs::create_dir_all(&path).and_then(|()| {
            let owner = File::create(path.join(OWNER))?;
            let locked = owner.try_lock();
            keep(owner, locked)
        });
        match owner {
            Ok(owner) => Ok(Self {
                path,
                owner: Some(owner),
            }),
            Err(source) => Err(DownloaderError::Io {
                operation: "create the work folder",
                path,
                source,
            }),
        }
    }

    /// Where it is.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// The owner file, unless another run has it.
///
/// Some disks have no file locks. The lock only helps to clear up later, so
/// that is no reason to refuse a download.
fn keep(owner: File, locked: std::result::Result<(), TryLockError>) -> std::io::Result<File> {
    match locked {
        Ok(()) | Err(TryLockError::Error(_)) => Ok(owner),
        Err(error @ TryLockError::WouldBlock) => Err(error.into()),
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        // Closed first: Windows deletes no folder with an open file in it.
        drop(self.owner.take());
        let path = std::mem::take(&mut self.path);
        if std::fs::remove_dir_all(&path).is_ok() {
            return;
        }
        // A thread, because this may run where there is no runtime, and must
        // not hold up whoever is dropping. The next sweep is the last resort.
        std::thread::spawn(move || delete_patiently(&path, DELETE_FOR));
    }
}

/// Keep trying to delete `path` for as long as `limit`.
fn delete_patiently(path: &Path, limit: Duration) {
    let started = std::time::Instant::now();
    while let Err(error) = std::fs::remove_dir_all(path) {
        if error.kind() == std::io::ErrorKind::NotFound {
            return;
        }
        if started.elapsed() > limit {
            tracing::warn!(path = %path.display(), %error, "could not remove a work folder");
            return;
        }
        std::thread::sleep(DELETE_EVERY);
    }
}

fn parent() -> PathBuf {
    std::env::temp_dir().join(PARENT)
}

/// Delete the work folders of runs that ended without doing it themselves.
///
/// Safe at any time, and beside another copy of the app: see the module docs.
pub async fn sweep() {
    // Off the runtime: deleting a gigabyte takes a moment.
    let _ = tokio::task::spawn_blocking(|| sweep_in(&parent(), JUST_MADE)).await;
}

fn sweep_in(parent: &Path, just_made: Duration) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        if is_ours(&entry) && is_abandoned(&entry, just_made) {
            let path = entry.path();
            if let Err(error) = std::fs::remove_dir_all(&path) {
                tracing::debug!(path = %path.display(), %error, "could not sweep a work folder");
            }
        }
    }
}

/// Whether [`Staging`] made this: a real folder, named exactly like one.
fn is_ours(entry: &std::fs::DirEntry) -> bool {
    entry.file_type().is_ok_and(|kind| kind.is_dir())
        && entry.file_name().to_str().is_some_and(|name| {
            uuid::Uuid::parse_str(name).is_ok_and(|id| {
                id.get_version() == Some(uuid::Version::Random) && id.to_string() == name
            })
        })
}

/// Whether the run that made this folder is over.
fn is_abandoned(entry: &std::fs::DirEntry, just_made: Duration) -> bool {
    let made = entry.metadata().and_then(|metadata| metadata.modified());
    let Some(age) = made.ok().and_then(|at| at.elapsed().ok()) else {
        return false;
    };
    // First, because looking at the lock takes it for a moment, and a run that
    // has just made this folder needs it then.
    age >= just_made
        && is_over(
            File::open(entry.path().join(OWNER)).and_then(|owner| Ok(owner.try_lock()?)),
            age,
        )
}

/// What taking the lock of a folder this old says about its run.
fn is_over(locked: std::io::Result<()>, age: Duration) -> bool {
    match locked.map_err(|error| error.kind()) {
        // Free, or its run ended before it could make the file.
        Ok(()) | Err(ErrorKind::NotFound) => true,
        Err(ErrorKind::WouldBlock) => false,
        Err(_) => age >= NO_LONGER_RUNNING,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dropping_a_work_folder_deletes_it() {
        let staging = Staging::create().await.expect("created");
        let path = staging.path().to_path_buf();
        std::fs::write(path.join("source.webm"), "x").expect("write");
        drop(staging);
        assert!(!path.exists());
    }

    #[test]
    fn a_sweep_takes_only_the_work_folders_nobody_is_using() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let make = |name: &str| {
            let path = temp.path().join(name);
            std::fs::create_dir(&path).expect("create");
            std::fs::write(path.join(OWNER), "").expect("write");
            path
        };
        let abandoned = make(&uuid::Uuid::new_v4().to_string());
        std::fs::write(abandoned.join("source.webm"), "x").expect("write");
        let others = [
            make("Music"),
            make(&uuid::Uuid::new_v4().to_string().to_uppercase()),
            make(&uuid::Uuid::new_v4().simple().to_string()),
            make(&uuid::Uuid::nil().to_string()),
        ];
        let file = temp.path().join(uuid::Uuid::new_v4().to_string());
        std::fs::write(&file, "").expect("write");
        let used = Staging::create_in(temp.path()).expect("created");

        sweep_in(temp.path(), JUST_MADE);
        assert!(abandoned.exists(), "it may be about to get its lock");

        sweep_in(temp.path(), Duration::ZERO);
        assert!(!abandoned.exists());
        assert!(used.path().exists(), "its run is still going");
        assert!(file.exists() && others.iter().all(|other| other.exists()));
    }

    /// A sweep looks at every folder's lock, and looking takes it.
    #[test]
    fn a_sweep_never_gets_in_the_way_of_a_new_work_folder() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let done = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|scope| {
            for _ in 0..3 {
                scope.spawn(|| {
                    while !done.load(std::sync::atomic::Ordering::Relaxed) {
                        sweep_in(temp.path(), JUST_MADE);
                    }
                });
            }
            let made: Vec<_> = (0..2_000)
                .map(|_| Staging::create_in(temp.path()).map(drop))
                .collect();
            done.store(true, std::sync::atomic::Ordering::Relaxed);
            let failed = made.iter().filter(|made| made.is_err()).count();
            assert_eq!(failed, 0);
        });
    }

    #[test]
    fn a_disk_without_locks_still_gets_a_work_folder_and_keeps_it() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let owner = || File::create(temp.path().join(OWNER)).expect("create");
        let no_locks = || std::io::Error::from(ErrorKind::Unsupported);

        assert!(keep(owner(), Err(TryLockError::Error(no_locks()))).is_ok());
        assert!(keep(owner(), Err(TryLockError::WouldBlock)).is_err());

        let an_hour = Duration::from_secs(60 * 60);
        assert!(!is_over(Err(no_locks()), an_hour), "it may be running");
        assert!(is_over(Err(no_locks()), NO_LONGER_RUNNING));
        assert!(is_over(Err(ErrorKind::NotFound.into()), an_hour));
    }

    /// Unix refuses to delete from a folder without write permission, which
    /// stands in for a file Windows will not let go of yet.
    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_deleted_yet_is_tried_again() {
        use std::os::unix::fs::PermissionsExt as _;

        let temp = tempfile::tempdir().expect("a temporary directory");
        let staging = Staging::create_in(temp.path()).expect("created");
        let path = staging.path().to_path_buf();
        let allow = |mode| {
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).expect("set");
        };
        allow(0o500);
        drop(staging);
        assert!(path.exists());

        allow(0o700);
        for _ in 0..100 {
            if !path.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("it was never tried again");
    }

    #[test]
    fn a_folder_that_stays_locked_is_given_up_on() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        // A file is not a folder, so this fails every time.
        let file = temp.path().join("file");
        std::fs::write(&file, "").expect("write");
        delete_patiently(&file, Duration::ZERO);
        assert!(file.exists());
    }
}
