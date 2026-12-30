//! `lyrics:repair-*`: the user's corrections to one track's lyrics.
//!
//! What a repair means to a fetch is in [`super::lyrics::lyrics_fetch`]; this
//! module reads and writes the rows and runs the manual search. Nothing here
//! touches a lyric file or a tag.
//!
//! The offset is not applied on this side of the bridge. The renderer shifts
//! the timed lines in the one hook every lyrics surface reads, so stepping it
//! while a song plays costs no refetch.

use std::collections::HashSet;

use shiranami_core::UNKNOWN_ARTIST;
use shiranami_core::models::lyrics::{LyricsCandidate, LyricsChoice, LyricsRepair, LyricsResult};
use shiranami_db::repo::{lyrics_repairs, tracks};
use shiranami_integrations::lyrics::{
    GateAnswer, LYRICS_TEXT_MAX_BYTES, WriteGate, parse_lrc, picked_result,
};
use shiranami_metadata::lookup::{clean_title_for_search, split_artist_and_title};
use tauri::State;

use crate::error::{CommandResult, WireResultExt as _, bad_request};
use crate::state::AppState;

/// Register this namespace's commands with [`crate::commands::registry`].
macro_rules! commands {
    (queue = [$($tail:ident,)*], collected = [$($collected:tt)*]) => {
        crate::commands::registry::gather! {
            queue = [$($tail,)*],
            collected = [$($collected)*
                crate::commands::lyrics_repair::lyrics_repair_get,
                crate::commands::lyrics_repair::lyrics_repair_search,
                crate::commands::lyrics_repair::lyrics_repair_set_content,
                crate::commands::lyrics_repair::lyrics_repair_set_offset,
            ]
        }
    };
}
pub(crate) use commands;

/// The largest shift either way. Longer than any intro a wrong edit adds.
pub const LYRICS_OFFSET_LIMIT_MS: i32 = 600_000;

/// The longest title or artist a search accepts, in characters.
const SEARCH_FIELD_MAX_CHARS: usize = 200;

/// `lyrics:repair-get`: one track's repair and its search prefill.
#[tauri::command]
#[specta::specta]
pub async fn lyrics_repair_get(
    state: State<'_, AppState>,
    track_id: String,
) -> CommandResult<LyricsRepair> {
    let mut conn = state.conn().await?;
    let row = lyrics_repairs::get(&mut conn, &track_id).await.wire()?;
    let track = tracks::get(&mut conn, &track_id).await.wire()?;

    let (search_title, search_artist) = track
        .map(|track| {
            search_terms(
                &track.title,
                track.artist.as_deref().unwrap_or(UNKNOWN_ARTIST),
            )
        })
        .unwrap_or_default();

    Ok(LyricsRepair {
        choice: row.as_ref().map_or(LyricsChoice::Auto, |row| row.choice),
        offset_ms: row.map_or(0, |row| clamp_offset(row.offset_ms)),
        search_title,
        search_artist,
    })
}

/// `lyrics:repair-search`: candidates for a title and artist the user typed.
///
/// The song's tags are not involved: the two strings are the whole query.
#[tauri::command]
#[specta::specta]
pub async fn lyrics_repair_search(
    state: State<'_, AppState>,
    title: String,
    artist: String,
) -> CommandResult<Vec<LyricsCandidate>> {
    let title = title.trim();
    let artist = artist.trim();
    if title.is_empty() {
        return Err(bad_request("the lyrics search needs a title"));
    }
    if title.chars().count() > SEARCH_FIELD_MAX_CHARS
        || artist.chars().count() > SEARCH_FIELD_MAX_CHARS
    {
        return Err(bad_request("the lyrics search is too long"));
    }

    super::lyrics::lyrics_service(&state)?
        .search(title, artist)
        .await
        .wire()
}

/// `lyrics:repair-set-content`: pick a result, declare the song lyric-less, or
/// go back to automatic. Each resets the offset.
#[tauri::command]
#[specta::specta]
pub async fn lyrics_repair_set_content(
    state: State<'_, AppState>,
    track_id: String,
    choice: LyricsChoice,
    synced_lrc: Option<String>,
    plain: Option<String>,
) -> CommandResult<()> {
    validate_content(choice, synced_lrc.as_deref(), plain.as_deref())?;

    let mut conn = state.conn().await?;
    lyrics_repairs::set_content(
        &mut conn,
        &track_id,
        choice,
        synced_lrc.as_deref(),
        plain.as_deref(),
    )
    .await
    .wire()
}

/// `lyrics:repair-set-offset`: shift this track's timed lines.
#[tauri::command]
#[specta::specta]
pub async fn lyrics_repair_set_offset(
    state: State<'_, AppState>,
    track_id: String,
    offset_ms: i32,
) -> CommandResult<()> {
    let offset_ms = clamp_offset(i64::from(offset_ms));

    let mut conn = state.conn().await?;
    lyrics_repairs::set_offset(&mut conn, &track_id, i64::from(offset_ms))
        .await
        .wire()
}

/// The answer a repair gives on its own, or `None` for an automatic track.
pub(super) async fn repaired_result(
    state: &AppState,
    track_id: &str,
) -> CommandResult<Option<LyricsResult>> {
    let row = lyrics_repairs::get(&mut *state.conn().await?, track_id)
        .await
        .wire()?;

    Ok(row.and_then(|row| match row.choice {
        LyricsChoice::Auto => None,
        LyricsChoice::Picked => Some(picked_result(row.synced_lrc.as_deref(), row.plain)),
        LyricsChoice::None => Some(LyricsResult {
            synced: None,
            plain: None,
            source: None,
        }),
    }))
}

/// The tracks an automatic lyric file must not be written for.
pub(super) async fn chosen_track_ids(state: &AppState) -> CommandResult<HashSet<String>> {
    lyrics_repairs::chosen_track_ids(&mut *state.conn().await?)
        .await
        .wire()
}

/// Vetoes the write-back of a track repaired since its lookup began.
pub(super) struct RepairGate<'a>(pub(super) &'a AppState);

impl WriteGate for RepairGate<'_> {
    fn may_write<'a>(&'a self, track_id: &'a str) -> GateAnswer<'a> {
        // An unreadable row counts as repaired: a skipped file can be written
        // later, a wrong one stays on disk.
        Box::pin(async move { matches!(repaired_result(self.0, track_id).await, Ok(None)) })
    }
}

fn clamp_offset(offset_ms: i64) -> i32 {
    let limit = i64::from(LYRICS_OFFSET_LIMIT_MS);
    i32::try_from(offset_ms.clamp(-limit, limit)).unwrap_or(0)
}

/// What a search starts from: the tags with upload noise removed. An unknown
/// artist is left out rather than searched for.
fn search_terms(title: &str, artist: &str) -> (String, String) {
    let (artist, title) = split_artist_and_title(title, artist);
    let title = clean_title_for_search(&title, &artist);
    let artist = if artist == UNKNOWN_ARTIST {
        String::new()
    } else {
        artist
    };
    (title, artist)
}

fn validate_content(
    choice: LyricsChoice,
    synced_lrc: Option<&str>,
    plain: Option<&str>,
) -> CommandResult<()> {
    if choice != LyricsChoice::Picked {
        return Ok(());
    }

    if [synced_lrc, plain]
        .iter()
        .flatten()
        .any(|text| text.len() > LYRICS_TEXT_MAX_BYTES)
    {
        return Err(bad_request("the picked lyrics are too long"));
    }

    let has_timed = synced_lrc.is_some_and(|text| !parse_lrc(text).is_empty());
    let has_plain = plain.is_some_and(|text| !text.trim().is_empty());
    if !has_timed && !has_plain {
        return Err(bad_request("the picked lyrics are empty"));
    }

    Ok(())
}

#[cfg(test)]
#[path = "tests/lyrics_repair.rs"]
mod command_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// A repaired track is answered from the database alone: there is no
    /// lyrics service installed here, so reaching for one would fail.
    #[tokio::test]
    async fn a_repair_answers_before_any_source() {
        use shiranami_core::models::TrackCreateInput;
        use shiranami_db::repo::tracks;

        let dir = tempfile::tempdir().expect("a temp dir");
        let state = crate::state::tests::state_over(dir.path()).await;
        let id = {
            let mut conn = state.conn().await.expect("a connection");
            tracks::add(
                &mut conn,
                &TrackCreateInput {
                    file_path: "/music/a.mp3".to_owned(),
                    title: "A".to_owned(),
                    ..TrackCreateInput::default()
                },
            )
            .await
            .expect("insert")
            .expect("a row")
            .id
        };

        assert_eq!(repaired_result(&state, &id).await.expect("read"), None);

        for (choice, text, lines) in [
            (LyricsChoice::Picked, Some("[00:01.00]Hi"), Some(1)),
            (LyricsChoice::None, None, None),
        ] {
            lyrics_repairs::set_content(
                &mut state.conn().await.expect("a connection"),
                &id,
                choice,
                text,
                None,
            )
            .await
            .expect("save");

            let found = repaired_result(&state, &id)
                .await
                .expect("read")
                .expect("the repair answers");
            assert_eq!(found.synced.map(|synced| synced.len()), lines);
        }
    }

    #[test]
    fn a_pick_needs_text_and_the_other_choices_do_not() {
        assert!(validate_content(LyricsChoice::Picked, None, None).is_err());
        assert!(validate_content(LyricsChoice::Picked, Some("[ar:x]"), Some("  ")).is_err());
        assert!(validate_content(LyricsChoice::Picked, Some("[00:01.00]Hi"), None).is_ok());
        assert!(validate_content(LyricsChoice::None, None, None).is_ok());
        assert!(validate_content(LyricsChoice::Auto, None, None).is_ok());
    }

    #[test]
    fn the_offset_is_bounded_both_ways() {
        assert_eq!(clamp_offset(i64::MAX), LYRICS_OFFSET_LIMIT_MS);
        assert_eq!(clamp_offset(i64::MIN), -LYRICS_OFFSET_LIMIT_MS);
        assert_eq!(clamp_offset(-250), -250);
    }

    #[test]
    fn the_search_starts_from_cleaned_tags() {
        assert_eq!(
            search_terms("Lil Peep - Belgium (Official Video)", UNKNOWN_ARTIST),
            ("Belgium".to_owned(), "Lil Peep".to_owned())
        );
        assert_eq!(
            search_terms("Belgium", UNKNOWN_ARTIST),
            ("Belgium".to_owned(), String::new())
        );
    }
}
