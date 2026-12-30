//! Per-track lyrics repairs (`0011_lyrics_repairs.sql`).
//!
//! Two independent writes share one row: which lyrics the track shows
//! ([`set_content`]) and how far its timed lines are shifted ([`set_offset`]).
//! Changing the content resets the offset, because an offset measured against
//! one set of timings says nothing about another. A row left at `auto` with no
//! offset carries no information and is deleted.

use std::collections::HashSet;

use shiranami_core::models::lyrics::LyricsChoice;
use sqlx::{Connection, SqliteConnection};

use crate::error::{DbError, Result};

/// One stored repair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LyricsRepairRow {
    /// Which lyrics the track shows.
    pub choice: LyricsChoice,
    /// The picked result's timed document, when `choice` is `picked`.
    pub synced_lrc: Option<String>,
    /// The picked result's plain text, when `choice` is `picked`.
    pub plain: Option<String>,
    /// Shift applied to timed lines, positive meaning later.
    pub offset_ms: i64,
}

fn failed(operation: &'static str) -> impl Fn(sqlx::Error) -> DbError {
    move |source| DbError::Query { operation, source }
}

fn choice_text(choice: LyricsChoice) -> &'static str {
    match choice {
        LyricsChoice::Auto => "auto",
        LyricsChoice::Picked => "picked",
        LyricsChoice::None => "none",
    }
}

fn choice_of(text: &str) -> LyricsChoice {
    match text {
        "picked" => LyricsChoice::Picked,
        "none" => LyricsChoice::None,
        _ => LyricsChoice::Auto,
    }
}

/// The repair stored for `track_id`, if any.
///
/// # Errors
///
/// Returns [`DbError::Query`] if the query fails.
pub async fn get(conn: &mut SqliteConnection, track_id: &str) -> Result<Option<LyricsRepairRow>> {
    let row: Option<(String, Option<String>, Option<String>, i64)> = sqlx::query_as(
        "SELECT choice, synced_lrc, plain, offset_ms FROM lyrics_repairs WHERE track_id = ?1",
    )
    .bind(track_id)
    .fetch_optional(conn)
    .await
    .map_err(failed("read the lyrics repair"))?;

    Ok(
        row.map(|(choice, synced_lrc, plain, offset_ms)| LyricsRepairRow {
            choice: choice_of(&choice),
            synced_lrc,
            plain,
            offset_ms,
        }),
    )
}

/// Set which lyrics `track_id` shows, resetting its offset.
///
/// `synced_lrc` and `plain` are stored only for [`LyricsChoice::Picked`].
/// [`LyricsChoice::Auto`] removes the row.
///
/// # Errors
///
/// Returns [`DbError::Query`] if the write fails, which includes a `track_id`
/// that names no track.
pub async fn set_content(
    conn: &mut SqliteConnection,
    track_id: &str,
    choice: LyricsChoice,
    synced_lrc: Option<&str>,
    plain: Option<&str>,
) -> Result<()> {
    if choice == LyricsChoice::Auto {
        sqlx::query("DELETE FROM lyrics_repairs WHERE track_id = ?1")
            .bind(track_id)
            .execute(conn)
            .await
            .map_err(failed("remove the lyrics repair"))?;
        return Ok(());
    }

    let keeps_text = choice == LyricsChoice::Picked;
    sqlx::query(
        "INSERT INTO lyrics_repairs (track_id, choice, synced_lrc, plain, offset_ms, updated_at) \
         VALUES (?1, ?2, ?3, ?4, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
         ON CONFLICT(track_id) DO UPDATE SET choice = excluded.choice, \
           synced_lrc = excluded.synced_lrc, plain = excluded.plain, offset_ms = 0, \
           updated_at = excluded.updated_at",
    )
    .bind(track_id)
    .bind(choice_text(choice))
    .bind(synced_lrc.filter(|_| keeps_text))
    .bind(plain.filter(|_| keeps_text))
    .execute(conn)
    .await
    .map_err(failed("save the lyrics repair"))?;

    Ok(())
}

/// Set the shift applied to `track_id`'s timed lines, keeping its content
/// choice.
///
/// # Errors
///
/// Returns [`DbError::Query`] if the write fails, which includes a `track_id`
/// that names no track.
pub async fn set_offset(conn: &mut SqliteConnection, track_id: &str, offset_ms: i64) -> Result<()> {
    let mut tx = conn
        .begin()
        .await
        .map_err(failed("begin saving the lyrics offset"))?;

    sqlx::query(
        "INSERT INTO lyrics_repairs (track_id, choice, offset_ms, updated_at) \
         VALUES (?1, 'auto', ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
         ON CONFLICT(track_id) DO UPDATE SET offset_ms = excluded.offset_ms, \
           updated_at = excluded.updated_at",
    )
    .bind(track_id)
    .bind(offset_ms)
    .execute(&mut *tx)
    .await
    .map_err(failed("save the lyrics offset"))?;

    sqlx::query(
        "DELETE FROM lyrics_repairs WHERE track_id = ?1 AND choice = 'auto' AND offset_ms = 0",
    )
    .bind(track_id)
    .execute(&mut *tx)
    .await
    .map_err(failed("tidy the lyrics repair"))?;

    tx.commit().await.map_err(failed("save the lyrics offset"))
}

/// Every track whose lyrics the user chose themselves (`picked` or `none`):
/// the ones an automatic lyric file must not be written for.
///
/// # Errors
///
/// Returns [`DbError::Query`] if the query fails.
pub async fn chosen_track_ids(conn: &mut SqliteConnection) -> Result<HashSet<String>> {
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT track_id FROM lyrics_repairs WHERE choice <> 'auto'")
            .fetch_all(conn)
            .await
            .map_err(failed("read the repaired tracks"))?;

    Ok(ids.into_iter().collect())
}
