//! Moving finished songs into the downloads folder: all of them, or none.

use std::collections::HashMap;
use std::io::{Error, ErrorKind, Result as IoResult};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use shiranami_core::sync::lock_or_recover as lock;
use tokio_util::sync::CancellationToken;

use crate::bin::install::remove_quietly;
use crate::error::{DownloaderError, Result};

/// The lock each folder's writers share, while it has any.
static WRITERS: LazyLock<Mutex<HashMap<PathBuf, Weak<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(Mutex::default);

/// Move `files` into place, all or none. Each is `(from, to)`, and every `to`
/// is in one folder.
///
/// A file already at `to` is kept as it is: it is the same song from an earlier
/// run, and the library may point at it. An empty one is no song but what a
/// crash left, so it is replaced. Returns `false` when `cancel` fired,
/// after taking back what had been moved.
///
/// Runs that write to the same folder take turns. Otherwise one could count a
/// song as already there that the other is about to take back.
///
/// # Errors
///
/// When a file cannot be moved, also after taking back the others.
pub async fn publish(files: &[(PathBuf, PathBuf)], cancel: &CancellationToken) -> Result<bool> {
    publish_by(move_file, files, cancel).await
}

/// [`publish`], moving each file with `put`: the tests need the copy too.
async fn publish_by(
    put: impl AsyncFn(&Path, &Path) -> IoResult<bool>,
    files: &[(PathBuf, PathBuf)],
    cancel: &CancellationToken,
) -> Result<bool> {
    let Some(folder) = files.first().and_then(|(_, to)| to.parent()) else {
        return Ok(true);
    };
    let turn = turn_for(folder);
    let _turn = tokio::select! {
        biased;
        () = cancel.cancelled() => return Ok(false),
        turn = turn.lock() => turn,
    };

    let is_new = !tokio::fs::try_exists(folder).await.unwrap_or(true);
    if is_new {
        tokio::fs::create_dir_all(folder)
            .await
            .map_err(|source| unsaved(folder, source))?;
    }

    // No other run is writing here now, so these are from one that crashed.
    clear_partials(folder).await;

    let mut moved: Vec<&Path> = Vec::new();
    let mut outcome = Ok(true);
    for (from, to) in files {
        if cancel.is_cancelled() {
            outcome = Ok(false);
            break;
        }
        if is_empty(to).await {
            remove_quietly(to).await;
        }
        match put(from, to).await {
            Ok(true) => moved.push(to),
            Ok(false) => {}
            Err(source) => {
                outcome = Err(unsaved(to, source));
                break;
            }
        }
    }

    if !matches!(outcome, Ok(true)) {
        for path in moved {
            remove_quietly(path).await;
        }
        if is_new {
            // Fails when something else is in there, which is the point.
            let _ = tokio::fs::remove_dir(folder).await;
        }
    }
    outcome
}

/// The lock shared by everything writing to `folder` now.
fn turn_for(folder: &Path) -> Arc<tokio::sync::Mutex<()>> {
    let mut writers = lock(&WRITERS);
    writers.retain(|_, writer| writer.strong_count() > 0);
    if let Some(turn) = writers.get(folder).and_then(Weak::upgrade) {
        return turn;
    }
    let turn = Arc::default();
    writers.insert(folder.to_path_buf(), Arc::downgrade(&turn));
    turn
}

fn unsaved(path: &Path, source: Error) -> DownloaderError {
    DownloaderError::Io {
        operation: "save",
        path: path.to_path_buf(),
        source,
    }
}

/// Move one file. Returns whether it is new.
async fn move_file(from: &Path, to: &Path) -> IoResult<bool> {
    match rename_new(from, to).await {
        Err(error) if error.kind() == ErrorKind::CrossesDevices => copy_file(from, to).await,
        moved => moved,
    }
}

/// [`move_file`] when the downloads folder is on another disk.
///
/// Copied under a name no scan reads as music, so a half-written song is never
/// imported, and that no other run can be writing to.
async fn copy_file(from: &Path, to: &Path) -> IoResult<bool> {
    if tokio::fs::try_exists(to).await? {
        return Ok(false);
    }
    let partial = partial_of(to);
    let copied = match tokio::fs::copy(from, &partial).await {
        Ok(_) => rename_new(&partial, to).await,
        Err(error) => Err(error),
    };
    remove_quietly(&partial).await;
    copied
}

/// A new name to copy the song at `to` under.
fn partial_of(to: &Path) -> PathBuf {
    let mut partial = to.as_os_str().to_owned();
    partial.push(format!(".{}.part", uuid::Uuid::new_v4().simple()));
    PathBuf::from(partial)
}

/// Whether `name` is exactly what [`partial_of`] makes for a song.
fn is_partial(name: &str) -> bool {
    name.strip_suffix(".part")
        .and_then(|name| name.rsplit_once('.'))
        .is_some_and(|(song, id)| {
            song.len() > ".mp3".len()
                && song.ends_with(".mp3")
                && uuid::Uuid::parse_str(id).is_ok_and(|parsed| {
                    parsed.get_version() == Some(uuid::Version::Random)
                        && parsed.simple().to_string() == id
                })
        })
}

/// Delete the half-copied songs a crash left in `folder`.
async fn clear_partials(folder: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(folder).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_str().is_some_and(is_partial)
            && entry.file_type().await.is_ok_and(|kind| kind.is_file())
        {
            remove_quietly(&entry.path()).await;
        }
    }
}

/// Whether there is an empty file at `path`: [`take_name`] makes one, and a
/// crash right after leaves it.
async fn is_empty(path: &Path) -> bool {
    tokio::fs::symlink_metadata(path)
        .await
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() == 0)
}

/// Rename, but never over a file that is already there, which a plain rename
/// replaces without a word. Returns whether the name was free.
async fn rename_new(from: &Path, to: &Path) -> IoResult<bool> {
    match tokio::fs::hard_link(from, to).await {
        Ok(()) => {
            remove_quietly(from).await;
            Ok(true)
        }
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(error) if error.kind() == ErrorKind::CrossesDevices => Err(error),
        // A disk without hard links, as many USB sticks are.
        Err(_) => take_name(from, to).await,
    }
}

/// [`rename_new`] without hard links: an empty file takes the name first, so
/// the rename has only that to replace.
async fn take_name(from: &Path, to: &Path) -> IoResult<bool> {
    let taken = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .await;
    match taken {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => return Ok(false),
        Err(error) => return Err(error),
    }
    let renamed = tokio::fs::rename(from, to).await;
    if renamed.is_err() {
        remove_quietly(to).await;
    }
    renamed.map(|()| true)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn staged(root: &Path, names: &[&str]) -> Vec<(PathBuf, PathBuf)> {
        let mut files = Vec::new();
        for name in names {
            let from = root.join(format!("staged-{name}"));
            tokio::fs::write(&from, name).await.expect("write");
            files.push((from, root.join("out").join(name)));
        }
        files
    }

    #[tokio::test]
    async fn everything_arrives() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1", "2"]).await;
        assert!(
            publish(&files, &CancellationToken::new())
                .await
                .expect("published")
        );
        assert!(files.iter().all(|(from, to)| !from.exists() && to.exists()));
    }

    #[tokio::test]
    async fn a_failure_midway_takes_back_the_ones_already_moved() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let mut files = staged(temp.path(), &["1", "2"]).await;
        files[1].0 = temp.path().join("missing");

        assert!(publish(&files, &CancellationToken::new()).await.is_err());
        assert!(!temp.path().join("out").exists());
    }

    #[tokio::test]
    async fn an_existing_file_is_neither_replaced_nor_taken_back() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let mut files = staged(temp.path(), &["1", "2", "3"]).await;
        std::fs::create_dir(temp.path().join("out")).expect("create");
        std::fs::write(temp.path().join("out/1"), "older").expect("write");
        files[2].0 = temp.path().join("missing");

        assert!(publish(&files, &CancellationToken::new()).await.is_err());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("out/1")).expect("still there"),
            "older"
        );
        assert!(!temp.path().join("out/2").exists());
    }

    #[tokio::test]
    async fn an_empty_file_a_crash_left_is_not_taken_for_the_song() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1.mp3", "2.mp3"]).await;
        std::fs::create_dir(temp.path().join("out")).expect("create");
        std::fs::write(&files[0].1, "").expect("write");
        std::fs::write(&files[1].1, "older").expect("write");

        assert!(
            publish(&files, &CancellationToken::new())
                .await
                .expect("published")
        );
        let read = |at: &Path| std::fs::read_to_string(at).expect("text");
        assert_eq!(read(&files[0].1), "1.mp3");
        assert_eq!(read(&files[1].1), "older");
    }

    #[tokio::test]
    async fn only_half_copied_songs_are_cleared() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1.mp3"]).await;
        let out = temp.path().join("out");
        std::fs::create_dir(&out).expect("create");
        let left = partial_of(&out.join("An older song.mp3"));
        std::fs::write(&left, "half").expect("write");

        let id = uuid::Uuid::new_v4();
        let others = [
            "a.part".to_owned(),
            "a.mp3.part".to_owned(),
            format!("{}.part", id.simple()),
            format!(".mp3.{}.part", id.simple()),
            format!("a.webm.{}.part", id.simple()),
            format!("a.mp3.{id}.part"),
            format!("a.mp3.{}.part", uuid::Uuid::nil().simple()),
            format!("a.mp3.{}", id.simple()),
        ];
        for other in &others {
            std::fs::write(out.join(other), "theirs").expect("write");
        }
        let folder = out.join(format!("b.mp3.{}.part", id.simple()));
        std::fs::create_dir(&folder).expect("create");

        assert!(
            publish(&files, &CancellationToken::new())
                .await
                .expect("published")
        );
        assert!(!left.exists());
        assert!(folder.exists() && others.iter().all(|other| out.join(other).exists()));
    }

    #[tokio::test]
    async fn cancelling_leaves_nothing() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1"]).await;
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(!publish(&files, &cancel).await.expect("not an error"));
        assert!(!temp.path().join("out").exists());
    }

    /// Two runs of one mix at once, across disks: one saves everything, the
    /// other fails on its last song and takes its own back.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_failing_run_never_takes_a_song_from_one_that_worked() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let out = temp.path().join("out");
        let names = ["1", "2", "3", "4", "5"];

        for round in 0..100 {
            let mut runs = Vec::new();
            for run in ["fails", "works"] {
                let folder = temp.path().join(run);
                std::fs::create_dir_all(&folder).expect("create");
                let mut files = staged(&folder, &names).await;
                for ((_, to), name) in files.iter_mut().zip(names) {
                    *to = out.join(name);
                }
                if run == "fails" {
                    files.push((temp.path().join("missing"), out.join("6")));
                }
                runs.push(tokio::spawn(async move {
                    publish_by(copy_file, &files, &CancellationToken::new()).await
                }));
            }
            assert!(runs.remove(0).await.expect("ran").is_err());
            assert!(runs.remove(0).await.expect("ran").expect("published"));

            let mut found: Vec<_> = std::fs::read_dir(&out)
                .expect("readable")
                .map(|entry| entry.expect("readable").file_name())
                .collect();
            found.sort();
            assert_eq!(found, names, "round {round}");
            std::fs::remove_dir_all(&out).expect("removed");
        }
    }

    #[tokio::test]
    async fn no_way_of_moving_a_file_replaces_one() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let at = |name: &str| temp.path().join(name);
        std::fs::write(at("to"), "older").expect("write");
        std::fs::write(at("from"), "newer").expect("write");

        for kept in [
            move_file(&at("from"), &at("to")).await,
            copy_file(&at("from"), &at("to")).await,
            take_name(&at("from"), &at("to")).await,
        ] {
            assert!(!kept.expect("not an error"));
        }
        assert_eq!(std::fs::read_to_string(at("to")).expect("text"), "older");

        assert!(copy_file(&at("from"), &at("copied")).await.expect("free"));
        assert!(take_name(&at("from"), &at("taken")).await.expect("free"));
        for new in ["copied", "taken"] {
            assert_eq!(std::fs::read_to_string(at(new)).expect("text"), "newer");
        }
        assert_eq!(std::fs::read_dir(temp.path()).expect("readable").count(), 3);
    }

    #[tokio::test]
    async fn waiting_for_another_run_can_be_cancelled() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1"]).await;
        let turn = turn_for(&temp.path().join("out"));
        let _busy = turn.lock().await;

        let cancel = CancellationToken::new();
        let (published, ()) = tokio::join!(publish(&files, &cancel), async { cancel.cancel() });
        assert!(!published.expect("not an error"));
    }
}
