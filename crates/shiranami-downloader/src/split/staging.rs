//! The private folder a long download is worked on in.
//!
//! Never inside the downloads folder: a library scan reads that at any moment,
//! and would import a half-cut mix. [`super::publish`] moves the finished songs.

use std::path::{Path, PathBuf};
use std::time::Duration;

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
}
