//! The ten `downloader:queue-*` channels.
//!
//! `enqueue`, `cancel`, `cancel-all`, `retry`, `retry-all`, `clear-completed`,
//! `pause`, `resume`, `mark-imported`, `get`.
//!
//! # Eight of the ten answer nothing, and that is the contract
//!
//! Only `enqueue` (the new item's id) and `get` (the snapshot) return a value.
//! The other eight answer `void` and the renderer learns what happened from the
//! `downloader:queue-state` event, which the driver broadcasts after every
//! structural change. That is v1's design and it is load-bearing: two clients
//! of the same queue — the downloads view and the mini player — stay in sync
//! because neither of them is the source of truth.
//!
//! It also means a test of these commands asserts on the **broadcast**, not on
//! the return value. There is nothing else to assert on.
//!
//! # `enqueue` re-checks the URL
//!
//! v1 guarded `queue-enqueue` with the same `isHttpUrl` check as the legacy
//! `download` channel, and the comment says why: this is the channel the
//! playlist importer feeds, so it is the one a tampered playlist payload
//! actually reaches. The guard is here rather than only inside the queue
//! because the queue would otherwise accept the item, persist it, and fail at
//! download time — after the renderer had already drawn a row for it.
//!
//! # `batchId` and `batchIndex` are a coupled pair
//!
//! v1's zod schema carried a `.refine` rejecting a half-specified pair, because
//! the importer treats a missing `batchId` as the single-item path and a
//! half-filled pair silently misroutes. serde cannot express that, so it is a
//! `BAD_REQUEST` here under the same code the zod failure produced.
//!
//! # `mark-imported` is not `clear-completed`
//!
//! Importing is a renderer-side concern — the queue only knows the file was
//! written — so `mark-imported` exists to let the renderer say "these rows are
//! done with" and have them dropped from the persisted table. Calling
//! `clear-completed` instead would also drop rows the renderer has not imported
//! yet, which after a restart is a downloaded file nothing will ever add to the
//! library.

use shiranami_core::models::{
    DownloadChapter, DownloadQueueItem, DownloadQueueSnapshot, EnqueueDownloadInput,
};
use shiranami_db::repo::{chapter_tracks, tracks};
use shiranami_downloader::chapters::MOST_CHAPTERS;
use shiranami_net::url_safety::is_http_url;
use tauri::State;

use super::deferred::queue;
use crate::error::{CommandResult, WireResultExt as _, bad_request};
use crate::state::AppState;

/// `downloader:queue-enqueue` — add one item, answering its generated id.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_enqueue(
    state: State<'_, AppState>,
    input: EnqueueDownloadInput,
) -> CommandResult<String> {
    validate_enqueue(&input)?;

    Ok(queue(&state)?.enqueue(input).await)
}

/// `downloader:queue-cancel` — cancel one item by id.
///
/// A no-op for an unknown id, exactly as v1 was: the renderer can fire this
/// from a row it drew before a `queue-state` event removed the item, and
/// rejecting would surface a race as an error.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_cancel(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    if id.is_empty() {
        return Err(bad_request("the download id must not be empty"));
    }

    queue(&state)?.cancel(&id).await;
    Ok(())
}

/// `downloader:queue-cancel-all` — cancel everything queued or active.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_cancel_all(state: State<'_, AppState>) -> CommandResult<()> {
    queue(&state)?.cancel_all().await;
    Ok(())
}

/// `downloader:queue-retry` — re-queue one failed item by id.
///
/// A no-op for an unknown id or a non-failed item, mirroring `queue-cancel`:
/// the renderer can fire this from a row a `queue-state` event has already
/// settled or removed, and rejecting would surface that race as an error.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_retry(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    if id.is_empty() {
        return Err(bad_request("the download id must not be empty"));
    }

    queue(&state)?.retry(&id).await;
    Ok(())
}

/// `downloader:queue-retry-all` — re-queue every failed item.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_retry_all(state: State<'_, AppState>) -> CommandResult<()> {
    queue(&state)?.retry_all_failed().await;
    Ok(())
}

/// `downloader:queue-clear-completed` — drop finished, failed and cancelled rows.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_clear_completed(state: State<'_, AppState>) -> CommandResult<()> {
    queue(&state)?.clear_completed().await;
    Ok(())
}

/// `downloader:queue-pause` — stop promoting queued items to active.
///
/// Survives a restart: the flag is persisted outside the queue table, because
/// an empty paused queue is a real state. See [`crate::downloads::queue`].
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_pause(state: State<'_, AppState>) -> CommandResult<()> {
    queue(&state)?.pause().await;
    Ok(())
}

/// `downloader:queue-resume` — start promoting again.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_resume(state: State<'_, AppState>) -> CommandResult<()> {
    queue(&state)?.resume().await;
    Ok(())
}

/// `downloader:queue-mark-imported` — drop rows the renderer has imported.
///
/// A split is only dropped once every song of it is in the library.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_mark_imported(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> CommandResult<()> {
    let queue = queue(&state)?;
    let left_out = settle_songs(&state, &queue.snapshot(), &ids).await;
    let done: Vec<String> = ids
        .into_iter()
        .filter(|id| !left_out.iter().any(|(unfinished, _)| unfinished == id))
        .collect();
    queue.mark_imported(&done).await;
    queue.mark_unimported(&left_out).await;
    Ok(())
}

/// Remember which mix the imported songs of these splits came from, and say
/// which splits have songs left to import, and how many.
///
/// Here because this is the one moment when the songs are in the library and
/// the queue still knows their chapters. The library is asked, not the
/// renderer, so one song that failed does not cost the others their record.
async fn settle_songs(
    state: &AppState,
    snapshot: &DownloadQueueSnapshot,
    ids: &[String],
) -> Vec<(String, u32)> {
    let mut left_out = Vec::new();
    for item in snapshot.items.iter().filter(|item| ids.contains(&item.id)) {
        let Some(songs) = &item.chapters else {
            continue;
        };
        let paths: Vec<String> = songs
            .iter()
            .filter_map(|song| song.file_path.clone())
            .collect();
        let missing = match missing_after_recording(state, item, songs, &paths).await {
            Ok(missing) => missing,
            Err(error) => {
                tracing::warn!(%error.message, "could not see which songs of a mix were imported");
                paths
            }
        };
        let mut count = 0;
        for path in missing {
            // One that was deleted meanwhile is not worth waiting for.
            count += u32::from(tokio::fs::try_exists(&path).await.unwrap_or(true));
        }
        if count > 0 {
            left_out.push((item.id.clone(), count));
        }
    }
    left_out
}

/// Record the songs the library holds, and return the paths it does not.
///
/// Failing to record only loses the "in your library" marks, so it must not
/// keep a finished row in the queue.
async fn missing_after_recording(
    state: &AppState,
    item: &DownloadQueueItem,
    songs: &[DownloadChapter],
    paths: &[String],
) -> CommandResult<Vec<String>> {
    let mut conn = state.conn().await?;
    if let Some(youtube_id) = &item.youtube_id
        && let Err(error) = chapter_tracks::record(&mut conn, youtube_id, songs).await
    {
        tracing::warn!(%error, "could not record where the songs of a mix came from");
    }
    let held = tracks::exists_many(&mut conn, paths).await.wire()?;
    Ok(paths
        .iter()
        .filter(|path| !held.contains(path))
        .cloned()
        .collect())
}

/// `downloader:queue-get` — the whole queue, for a renderer that just mounted.
#[tauri::command]
#[specta::specta]
pub async fn downloader_queue_get(
    state: State<'_, AppState>,
) -> CommandResult<DownloadQueueSnapshot> {
    Ok(queue(&state)?.snapshot())
}

/// v1's `downloaderEnqueueArgs`, minus what serde already enforces.
///
/// The two non-empty strings and the coupled batch pair; the optional fields'
/// presence and types are serde's.
fn validate_enqueue(input: &EnqueueDownloadInput) -> CommandResult<()> {
    if input.url.is_empty() {
        return Err(bad_request("the download URL must not be empty"));
    }
    if input.title.is_empty() {
        return Err(bad_request("the download title must not be empty"));
    }
    if !is_http_url(&input.url) {
        return Err(shiranami_core::error::ErrorPayload::of(
            &shiranami_downloader::DownloaderError::InvalidUrl {
                message: "Refusing to download a non-http(s) URL".to_owned(),
            },
        ));
    }
    if let Some(chapters) = &input.chapters {
        validate_chapters(chapters)?;
        if input.batch_id.is_some() {
            return Err(bad_request("a playlist item cannot be split into songs"));
        }
    }
    if input.batch_id.is_some() != input.batch_index.is_some() {
        return Err(bad_request(
            "batchId and batchIndex must be provided together",
        ));
    }

    Ok(())
}

/// Longest chapter title worth storing. Names are cut far shorter on disk.
const LONGEST_TITLE_BYTES: usize = 4_096;

/// A split has songs to make, every one with a length and a number of its own.
///
/// `file_path` is the queue's answer, never the renderer's question: the import
/// reads those paths back.
fn validate_chapters(chapters: &[DownloadChapter]) -> CommandResult<()> {
    if chapters.is_empty() || chapters.len() > MOST_CHAPTERS {
        return Err(bad_request("the number of chapters is out of range"));
    }
    let mut seen = std::collections::HashSet::new();
    for chapter in chapters {
        if chapter.end_ms <= chapter.start_ms
            || chapter.title.len() > LONGEST_TITLE_BYTES
            || chapter.file_path.is_some()
            || !seen.insert(chapter.index)
        {
            return Err(bad_request(format!(
                "chapter {} is not valid",
                chapter.index
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "queue_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "queue_split_tests.rs"]
mod split_tests;
