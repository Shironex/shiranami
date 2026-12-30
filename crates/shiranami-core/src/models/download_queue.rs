//! The download queue, ported from
//! `packages/contracts/src/domain/download-queue.ts`.
//!
//! The queue is an in-memory manager write-through persisted to a
//! `download_queue` table so it survives a restart; the renderer mirrors it in a
//! zustand store, hydrated on mount and kept in sync by a `queue-state` event.

use serde::{Deserialize, Serialize};
use specta::Type;
use specta_typescript::Number;

/// Download lifecycle status.
///
/// Tracks the **download** only: [`DownloadQueueStatus::Done`] means the file was
/// written to disk, not that it was imported into the library — import is a
/// separate renderer-side concern surfaced via toasts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum DownloadQueueStatus {
    /// Waiting for a concurrency slot.
    Queued,
    /// yt-dlp running, downloading.
    Active,
    /// yt-dlp post-processing (`ExtractAudio` / `Merger`).
    Converting,
    /// File written, path known. **Not** yet imported.
    Done,
    /// yt-dlp failed.
    Error,
    /// User cancelled — deliberately distinct from [`DownloadQueueStatus::Error`].
    Canceled,
}

/// One chapter of a long video, as one song of a split download.
///
/// The song's identity is the video id plus its times, never its title: titles
/// repeat, can be empty, and are edited by uploaders.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadChapter {
    /// Position in the video, from 1. Becomes the track number, and stays the
    /// same when only some of the chapters are downloaded.
    pub index: u32,
    /// The title the uploader gave it. Untrusted, and empty when there is none.
    pub title: String,
    /// Where it starts, in milliseconds.
    pub start_ms: u32,
    /// Where it ends, in milliseconds.
    pub end_ms: u32,
    /// The file it became. Set only once the split is done.
    #[specta(optional)]
    pub file_path: Option<String>,
}

/// What looking for chapters before a download found.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChapterLookup {
    /// The chapters in order, or empty when there is nothing to split.
    pub chapters: Vec<DownloadChapter>,
    /// Indexes of the chapters the library already holds.
    pub owned: Vec<u32>,
    /// Whether splitting can run here. It needs ffmpeg.
    pub can_split: bool,
}

/// One item in the download queue.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadQueueItem {
    /// Canonical identity, generated at enqueue.
    pub id: String,
    /// Source URL passed to yt-dlp. Secondary lookup key for search/playlist.
    pub url: String,
    /// YouTube video id when known; needed to cache the id at import time.
    #[specta(optional)]
    pub youtube_id: Option<String>,
    /// Display title for the row.
    pub title: String,
    /// Artwork URL for the row, when known.
    #[specta(optional)]
    pub thumbnail: Option<String>,
    /// Current lifecycle status.
    pub status: DownloadQueueStatus,
    /// Percentage 0–100. Meaningful while active or converting; `0` when queued.
    #[specta(type = Number)]
    pub progress: f64,
    /// Resolved file path once the status is [`DownloadQueueStatus::Done`].
    #[specta(optional)]
    pub file_path: Option<String>,
    /// Error message when the status is [`DownloadQueueStatus::Error`].
    #[specta(optional)]
    pub error: Option<String>,
    /// Playlist-import batch grouping; absent for single downloads.
    #[specta(optional)]
    pub batch_id: Option<String>,
    /// Position within the batch.
    #[specta(optional)]
    pub batch_index: Option<u32>,
    /// Source playlist title, denormalized onto every batch item so the renderer
    /// can reconstruct the batch coordinator after a restart. This lives only
    /// here on disk, in no renderer store.
    #[specta(optional)]
    pub batch_source_title: Option<String>,
    /// Whether finishing the batch should create a playlist.
    #[specta(optional)]
    pub batch_create_playlist: Option<bool>,
    /// The chapters to save as separate songs. Absent for an ordinary download.
    ///
    /// Once the item is [`DownloadQueueStatus::Done`] these are the songs that
    /// were written, each with its `file_path`, and the item's own `file_path`
    /// stays empty.
    #[specta(optional)]
    pub chapters: Option<Vec<DownloadChapter>>,
    /// How many of its songs could not be added to the library. Absent when
    /// none are missing, or before the import was tried. Never persisted.
    #[specta(optional)]
    pub unimported: Option<u32>,
    /// Enqueue time, epoch milliseconds. Orders the queue.
    #[specta(type = Number)]
    pub enqueued_at: i64,
    /// Start time, epoch milliseconds.
    #[specta(optional, type = Option<Number>)]
    pub started_at: Option<i64>,
    /// Finish time, epoch milliseconds. Drives clear-completed.
    #[specta(optional, type = Option<Number>)]
    pub finished_at: Option<i64>,
}

/// The whole queue as the renderer mirrors it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadQueueSnapshot {
    /// Every item, in enqueue order.
    pub items: Vec<DownloadQueueItem>,
    /// How many downloads may run at once.
    pub max_concurrency: u32,
    /// How many are running right now.
    pub active_count: u32,
    /// Whether queued items are being promoted to active.
    pub paused: bool,
}

/// Renderer → main payload to enqueue one download.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDownloadInput {
    /// Source URL to pass to yt-dlp.
    pub url: String,
    /// YouTube video id when known.
    #[specta(optional)]
    pub youtube_id: Option<String>,
    /// Display title for the row.
    pub title: String,
    /// Artwork URL for the row.
    #[specta(optional)]
    pub thumbnail: Option<String>,
    /// Playlist-import batch grouping.
    #[specta(optional)]
    pub batch_id: Option<String>,
    /// Position within the batch.
    #[specta(optional)]
    pub batch_index: Option<u32>,
    /// Source playlist title. Required together with `batch_id`.
    #[specta(optional)]
    pub batch_source_title: Option<String>,
    /// Whether finishing the batch should create a playlist.
    #[specta(optional)]
    pub batch_create_playlist: Option<bool>,
    /// The chapters to save as separate songs. Absent means one file.
    #[specta(optional)]
    pub chapters: Option<Vec<DownloadChapter>>,
}
