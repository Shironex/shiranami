//! The private folder a long download is worked on in.
//!
//! Never inside the downloads folder: a library scan reads that at any moment,
//! and would import a half-cut mix. Only finished songs are moved there, and
//! either all of them arrive or none do.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio_util::sync::CancellationToken;

use crate::bin::install::remove_quietly;
use crate::error::{DownloaderError, Result};

/// The folder every work folder is made in, under the system's temporary one.
const PARENT: &str = "shiranami-downloads";

/// A work folder this old belongs to a run that never got to clean up, because
/// the app was killed or the power went.
const ABANDONED: Duration = Duration::from_secs(3 * 24 * 60 * 60);

/// A work folder, deleted with everything in it when dropped.
///
/// Dropping covers success, failure, cancellation and a task aborted midway
/// alike, so no path can forget.
pub struct Staging(PathBuf);

impl Staging {
    /// Make an empty one, and clear what earlier runs left behind.
    ///
    /// # Errors
    ///
    /// When it cannot be created.
    pub async fn create() -> Result<Self> {
        let parent = std::env::temp_dir().join(PARENT);
        sweep(&parent).await;
        let path = parent.join(uuid::Uuid::new_v4().to_string());
        tokio::fs::create_dir_all(&path)
            .await
            .map_err(|source| DownloaderError::Io {
                operation: "create the work folder",
                path: path.clone(),
                source,
            })?;
        Ok(Self(path))
    }

    /// Where it is.
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0) {
            tracing::warn!(path = %self.0.display(), %error, "could not remove a work folder");
        }
    }
}

async fn sweep(parent: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(parent).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let abandoned = match entry.metadata().await {
            Ok(metadata) => metadata
                .modified()
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age > ABANDONED),
            Err(_) => false,
        };
        if abandoned {
            crate::bin::install::remove_dir_quietly(&entry.path()).await;
        }
    }
}

/// Move `files` into place, all or none. Each is `(from, to)`.
///
/// A file already at `to` is kept as it is: it is the same song from an earlier
/// run, and the library may point at it. Returns `false` when `cancel` fired,
/// after taking back what had been moved.
///
/// # Errors
///
/// When a file cannot be moved, also after taking back the others.
pub async fn publish(files: &[(PathBuf, PathBuf)], cancel: &CancellationToken) -> Result<bool> {
    let mut moved: Vec<&Path> = Vec::new();
    let mut made: Vec<PathBuf> = Vec::new();

    let mut outcome = Ok(true);
    for (from, to) in files {
        if cancel.is_cancelled() {
            outcome = Ok(false);
            break;
        }
        match place(from, to, &mut made).await {
            Ok(true) => moved.push(to),
            Ok(false) => {}
            Err(source) => {
                outcome = Err(DownloaderError::Io {
                    operation: "save",
                    path: to.clone(),
                    source,
                });
                break;
            }
        }
    }

    if !matches!(outcome, Ok(true)) {
        for path in moved {
            remove_quietly(path).await;
        }
        for folder in made {
            // Fails when something else is in there, which is the point.
            let _ = tokio::fs::remove_dir(&folder).await;
        }
    }
    outcome
}

/// Move one file. Returns whether it is new.
async fn place(from: &Path, to: &Path, made: &mut Vec<PathBuf>) -> std::io::Result<bool> {
    if tokio::fs::try_exists(to).await? {
        return Ok(false);
    }
    if let Some(folder) = to.parent()
        && !tokio::fs::try_exists(folder).await?
    {
        tokio::fs::create_dir_all(folder).await?;
        made.push(folder.to_path_buf());
    }
    if tokio::fs::rename(from, to).await.is_ok() {
        return Ok(true);
    }

    // The downloads folder is on another disk. Copied under a name no scan
    // reads as music, so a half-written song is never imported.
    let mut partial = to.as_os_str().to_owned();
    partial.push(".part");
    let partial = PathBuf::from(partial);
    let copied = async {
        tokio::fs::copy(from, &partial).await?;
        tokio::fs::rename(&partial, to).await
    }
    .await;
    if let Err(error) = copied {
        remove_quietly(&partial).await;
        return Err(error);
    }
    Ok(true)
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
    async fn cancelling_leaves_nothing() {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let files = staged(temp.path(), &["1"]).await;
        let cancel = CancellationToken::new();
        cancel.cancel();
        assert!(!publish(&files, &cancel).await.expect("not an error"));
        assert!(!temp.path().join("out").exists());
    }

    #[tokio::test]
    async fn dropping_a_work_folder_deletes_it() {
        let staging = Staging::create().await.expect("created");
        let path = staging.path().to_path_buf();
        std::fs::write(path.join("source.webm"), "x").expect("write");
        drop(staging);
        assert!(!path.exists());
    }
}
