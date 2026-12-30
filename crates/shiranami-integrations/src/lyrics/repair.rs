//! Where a user's own choice of lyrics meets the automatic sources: the veto on
//! writing a file for a repaired track, and the answer for a picked one.

use futures::future::BoxFuture;
use shiranami_core::models::lyrics::{LyricsCandidate, LyricsResult, LyricsSource};

use crate::lyrics::error::{LyricsError, Result};
use crate::lyrics::parse::parse_lrc;
use crate::lyrics::service::{LyricsRequest, LyricsService};

/// What [`WriteGate::may_write`] returns.
pub type GateAnswer<'a> = BoxFuture<'a, bool>;

/// Asked right before a lyric file is written for a library row, after the
/// lookup: the user may have repaired the track while it ran.
pub trait WriteGate: Send + Sync {
    /// Whether an automatic lyric file may still be written for `track_id`.
    fn may_write<'a>(&'a self, track_id: &'a str) -> GateAnswer<'a>;
}

/// The gate for a caller with nothing to protect.
pub struct AllowAll;

impl WriteGate for AllowAll {
    fn may_write<'a>(&'a self, _track_id: &'a str) -> GateAnswer<'a> {
        Box::pin(std::future::ready(true))
    }
}

pub(crate) async fn is_vetoed(request: &LyricsRequest, gate: &dyn WriteGate) -> bool {
    match request.track_id.as_deref() {
        Some(track_id) => !gate.may_write(track_id).await,
        None => false,
    }
}

/// The result for a track whose lyrics the user picked: the stored text, with
/// no file, cache or network consulted.
#[must_use]
pub fn picked_result(synced_lrc: Option<&str>, plain: Option<String>) -> LyricsResult {
    LyricsResult {
        synced: synced_lrc.map(parse_lrc).filter(|lines| !lines.is_empty()),
        plain,
        source: Some(LyricsSource::Lrclib),
    }
}

impl LyricsService {
    /// Search the directory for a title and artist the user typed.
    ///
    /// # Errors
    ///
    /// [`LyricsError::Lookup`] when the directory could not be reached.
    pub async fn search(&self, title: &str, artist: &str) -> Result<Vec<LyricsCandidate>> {
        self.lrclib
            .candidates(title, artist)
            .await
            .map_err(LyricsError::Lookup)
    }
}
