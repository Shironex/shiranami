//! What a long video can be split into, asked before it is downloaded.

use std::path::Path;

use shiranami_core::models::{ChapterLookup, DownloadChapter};
use shiranami_db::repo::chapter_tracks::{self, OwnedPart};
use shiranami_net::url_safety::is_http_url;
use tauri::State;

use super::deferred::services;
use crate::error::{CommandResult, WireResultExt as _, bad_request};
use crate::state::AppState;

/// How far a chapter's times may move and still be the same song. Uploaders
/// nudge them, and a site may round them differently next month.
const SAME_SONG_MS: u32 = 1_500;

/// `downloader:find-chapters`: the chapters of a video, and which of them the
/// library already holds.
///
/// `lookup` is an id the caller makes up, to cancel this run by.
#[tauri::command]
#[specta::specta]
pub async fn downloader_find_chapters(
    state: State<'_, AppState>,
    lookup: String,
    url: String,
    youtube_id: Option<String>,
) -> CommandResult<ChapterLookup> {
    if lookup.is_empty() {
        return Err(bad_request("the lookup id must not be empty"));
    }
    if !is_http_url(&url) {
        return Err(bad_request("the video URL must be http(s)"));
    }

    let services = services(&state)?;
    let chapters = services.find_chapters(&lookup, &url).await.wire()?;

    let parts = match youtube_id.filter(|_| !chapters.is_empty()) {
        Some(id) => {
            let mut conn = state.conn().await?;
            chapter_tracks::owned(&mut conn, &id).await.wire()?
        }
        None => Vec::new(),
    };

    Ok(ChapterLookup {
        owned: owned(&chapters, &parts, |path| path.is_file()),
        can_split: services.can_split(),
        chapters,
    })
}

/// `downloader:cancel-find-chapters`: stop a lookup nobody waits for any more.
#[tauri::command]
#[specta::specta]
pub async fn downloader_cancel_find_chapters(
    state: State<'_, AppState>,
    lookup: String,
) -> CommandResult<()> {
    services(&state)?.cancel_chapters(&lookup);
    Ok(())
}

/// The chapters that `parts` already cover. A song whose file is gone does not
/// count, so it can be downloaded again.
fn owned(
    chapters: &[DownloadChapter],
    parts: &[OwnedPart],
    exists: impl Fn(&Path) -> bool,
) -> Vec<u32> {
    chapters
        .iter()
        .filter(|chapter| {
            parts.iter().any(|part| {
                part.start_ms.abs_diff(chapter.start_ms) <= SAME_SONG_MS
                    && part.end_ms.abs_diff(chapter.end_ms) <= SAME_SONG_MS
                    && exists(Path::new(&part.file_path))
            })
        })
        .map(|chapter| chapter.index)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chapter_is_owned_when_its_times_match_and_its_file_is_there() {
        let chapter = |index, start_ms, end_ms| DownloadChapter {
            index,
            start_ms,
            end_ms,
            ..DownloadChapter::default()
        };
        let part = |start_ms, end_ms, path: &str| OwnedPart {
            start_ms,
            end_ms,
            file_path: path.to_owned(),
        };

        let owned = owned(
            &[
                chapter(1, 0, 60_000),
                chapter(2, 60_000, 120_000),
                chapter(3, 120_000, 180_000),
            ],
            &[
                part(400, 60_900, "/kept"),
                part(60_000, 120_000, "/deleted"),
                part(120_000, 150_000, "/kept"),
            ],
            |path| path == Path::new("/kept"),
        );

        assert_eq!(owned, [1]);
    }
}
