//! Which library tracks were cut from which part of which video.
//!
//! Written when a split download is imported, and read for three questions:
//! which chapters of a mix the library already holds, whether discovery should
//! stop suggesting that mix, and which tracks carry chapter tags that a
//! metadata lookup must not replace. See `0012_chapter_tracks.sql` for why this
//! is not `youtube_mappings`.

use std::collections::HashSet;

use shiranami_core::models::DownloadChapter;
use sqlx::{QueryBuilder, Sqlite, SqliteConnection};

use crate::error::Result;
use crate::repo::conn::failed;

/// Track ids per `IN (…)` list, as in [`crate::repo::youtube_mappings`].
const ID_CHUNK: usize = 500;

/// Record where the tracks at these chapters' files came from.
///
/// Keyed by path because that is what a finished split knows. A chapter whose
/// file is not in the library is skipped.
pub async fn record(
    conn: &mut SqliteConnection,
    youtube_id: &str,
    chapters: &[DownloadChapter],
) -> Result<()> {
    for chapter in chapters {
        let Some(path) = chapter.file_path.as_deref() else {
            continue;
        };
        sqlx::query(
            "INSERT INTO chapter_tracks (track_id, youtube_id, start_ms, end_ms) \
             SELECT id, ?2, ?3, ?4 FROM tracks WHERE file_path = ?1 \
             ON CONFLICT (track_id) DO UPDATE SET youtube_id = excluded.youtube_id, \
                start_ms = excluded.start_ms, end_ms = excluded.end_ms",
        )
        .bind(path)
        .bind(youtube_id)
        .bind(chapter.start_ms)
        .bind(chapter.end_ms)
        .execute(&mut *conn)
        .await
        .map_err(failed("record where a chapter track came from"))?;
    }

    Ok(())
}

/// One part of a video that the library holds as a track.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct OwnedPart {
    /// Where it starts in the video, in milliseconds.
    pub start_ms: u32,
    /// Where it ends, in milliseconds.
    pub end_ms: u32,
    /// Where the track's file should be.
    pub file_path: String,
}

/// Every part of this video the library holds.
pub async fn owned(conn: &mut SqliteConnection, youtube_id: &str) -> Result<Vec<OwnedPart>> {
    sqlx::query_as(
        "SELECT c.start_ms, c.end_ms, t.file_path \
           FROM chapter_tracks c JOIN tracks t ON t.id = c.track_id \
          WHERE c.youtube_id = ?1 ORDER BY c.start_ms",
    )
    .bind(youtube_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(failed("read the chapters the library holds"))
}

/// Which of these tracks were cut from a longer video.
pub async fn among(conn: &mut SqliteConnection, track_ids: &[String]) -> Result<HashSet<String>> {
    let mut found = HashSet::new();

    for chunk in track_ids.chunks(ID_CHUNK) {
        let mut builder =
            QueryBuilder::<Sqlite>::new("SELECT track_id FROM chapter_tracks WHERE track_id IN (");
        let mut list = builder.separated(", ");
        for id in chunk {
            list.push_bind(id.clone());
        }
        builder.push(")");

        let ids: Vec<String> = builder
            .build_query_scalar()
            .fetch_all(&mut *conn)
            .await
            .map_err(failed("find the tracks cut from a longer video"))?;
        found.extend(ids);
    }

    Ok(found)
}
