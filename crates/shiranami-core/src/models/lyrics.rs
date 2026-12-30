//! Lyrics wire types, ported from `packages/contracts/src/domain/lyrics.ts`.

use serde::{Deserialize, Serialize};
use specta::Type;
use specta_typescript::Number;

/// Where resolved lyrics came from.
///
/// The TypeScript union includes `null`; in Rust that is carried by the
/// `Option<LyricsSource>` on [`LyricsResult::source`] rather than by a variant,
/// so the generated union stays exhaustive over the real sources.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "kebab-case")]
pub enum LyricsSource {
    /// Fetched from the LRCLIB directory.
    Lrclib,
    /// A sidecar `.lrc` file next to the audio file.
    LocalLrc,
    /// A sidecar `.txt` file next to the audio file.
    LocalTxt,
    /// Embedded in the audio file's tags.
    Embedded,
}

/// One timestamped lyric line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    /// Seconds from track start.
    #[specta(type = Number)]
    pub time: f64,
    /// The line itself.
    pub text: String,
}

/// The `lyrics:fetch` result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    /// Timestamped lyrics, or `None` when only plain text (or nothing) exists.
    pub synced: Option<Vec<LyricLine>>,
    /// Plain, untimed lyrics.
    pub plain: Option<String>,
    /// Which source won; `None` when nothing was found.
    pub source: Option<LyricsSource>,
}

/// Which lyrics a track shows, as the user last chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "kebab-case")]
pub enum LyricsChoice {
    /// The automatic source ladder.
    Auto,
    /// A result the user picked from a search.
    Picked,
    /// The user said this song has no lyrics.
    None,
}

/// A track's lyrics repair, plus what to prefill a new search with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsRepair {
    /// Which lyrics the track shows.
    pub choice: LyricsChoice,
    /// Shift for timed lines in milliseconds, positive meaning later.
    pub offset_ms: i32,
    /// The track's title with upload noise removed.
    pub search_title: String,
    /// The track's artist, or empty when the tags name none.
    pub search_artist: String,
}

/// One search result the user can pick.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCandidate {
    /// The directory's record id.
    #[specta(type = Number)]
    pub id: i64,
    /// Song title as the directory has it.
    pub title: String,
    /// Artist as the directory has it.
    pub artist: String,
    /// Album, when the record names one.
    pub album: Option<String>,
    /// Length in seconds, when the record has one.
    #[specta(type = Option<Number>)]
    pub duration_seconds: Option<f64>,
    /// The timed document, when the record has usable timed lines.
    pub synced_lrc: Option<String>,
    /// Plain text, when the record has it.
    pub plain: Option<String>,
}
