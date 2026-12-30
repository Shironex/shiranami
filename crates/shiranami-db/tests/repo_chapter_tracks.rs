//! Where split songs came from, against a real database.
//!
//! Covers migration `0012` as an upgrading user meets it, the three questions
//! the table answers, and that a backup carries it.

#[path = "support/library.rs"]
mod library;

use shiranami_core::models::DownloadChapter;
use shiranami_db::repo::{backup, chapter_tracks, tracks, youtube_mappings};
use sqlx::{Connection, SqliteConnection};

use library::{add_track, fresh};

const MIX: &str = "abcdefghijk";

fn chapter(index: u32, path: &str) -> DownloadChapter {
    DownloadChapter {
        index,
        title: "Same title".to_owned(),
        start_ms: index * 1_000,
        end_ms: (index + 1) * 1_000,
        file_path: Some(path.to_owned()),
    }
}

#[tokio::test]
async fn one_video_maps_to_many_tracks_and_a_second_import_changes_nothing() {
    let mut lib = fresh().await;
    let first = add_track(lib.conn(), "/music/1.mp3", "One").await;
    let second = add_track(lib.conn(), "/music/2.mp3", "Two").await;
    let other = add_track(lib.conn(), "/music/other.mp3", "Other").await;
    let chapters = [
        chapter(1, "/music/1.mp3"),
        chapter(2, "/music/2.mp3"),
        chapter(3, "/music/not-imported.mp3"),
    ];

    for _ in 0..2 {
        chapter_tracks::record(lib.conn(), MIX, &chapters)
            .await
            .expect("record");
    }

    let owned = chapter_tracks::owned(lib.conn(), MIX).await.expect("read");
    let times: Vec<_> = owned
        .iter()
        .map(|part| (part.start_ms, part.end_ms))
        .collect();
    assert_eq!(times, [(1_000, 2_000), (2_000, 3_000)]);
    assert_eq!(owned[0].file_path, "/music/1.mp3");

    let cut = chapter_tracks::among(lib.conn(), &[first.clone(), second.clone(), other])
        .await
        .expect("read");
    assert_eq!(cut, [first.clone(), second].into());

    assert!(
        youtube_mappings::all_youtube_ids(lib.conn())
            .await
            .expect("read")
            .contains(MIX),
        "discovery must not offer a mix the user already split"
    );
    assert_eq!(
        youtube_mappings::get_for_track(lib.conn(), &first)
            .await
            .expect("read"),
        None,
        "a share link for one song must not open the whole mix"
    );
}

#[tokio::test]
async fn a_song_removed_from_the_library_can_be_downloaded_again() {
    let mut lib = fresh().await;
    let id = add_track(lib.conn(), "/music/1.mp3", "One").await;
    chapter_tracks::record(lib.conn(), MIX, &[chapter(1, "/music/1.mp3")])
        .await
        .expect("record");

    tracks::remove(lib.conn(), &id).await.expect("remove");

    assert_eq!(
        chapter_tracks::owned(lib.conn(), MIX).await.expect("read"),
        []
    );
}

async fn raw(path: &std::path::Path) -> SqliteConnection {
    SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .expect("the file opens")
}

/// Take a database back to before `0012`, seed it, and open it the app's way.
#[tokio::test]
async fn upgrading_keeps_the_queue_and_the_rollback_window() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let path = dir.path().join("shiranami.db");
    let opened = shiranami_db::open(&path).await.expect("a fresh database");
    opened.pool.close().await;

    let mut conn = raw(&path).await;
    sqlx::raw_sql(
        "DROP TABLE chapter_tracks;
         ALTER TABLE download_queue DROP COLUMN chapters;
         DELETE FROM _sqlx_migrations WHERE version = 12;
         INSERT INTO download_queue (id, url, title, status, enqueued_at)
           VALUES ('q1', 'https://youtu.be/abc', 'Waiting', 'queued', 1);",
    )
    .execute(&mut conn)
    .await
    .expect("the database is taken back");
    conn.close().await.expect("close");

    let opened = shiranami_db::open(&path).await.expect("the upgrade opens");
    let mut conn = opened.pool.acquire().await.expect("the one connection");

    let queue = shiranami_db::repo::download_queue::load(&mut conn)
        .await
        .expect("the queue loads");
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].chapters, None);
    assert_eq!(
        chapter_tracks::owned(&mut conn, MIX).await.expect("read"),
        []
    );
    let floor: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *conn)
        .await
        .expect("read");
    assert_eq!(floor, shiranami_db::compat::SCHEMA_FLOOR);
}

#[tokio::test]
async fn a_restored_backup_still_knows_the_split_songs() {
    let mut lib = fresh().await;
    add_track(lib.conn(), "/music/1.mp3", "One").await;
    chapter_tracks::record(lib.conn(), MIX, &[chapter(1, "/music/1.mp3")])
        .await
        .expect("record");

    let dir = tempfile::tempdir().expect("a temp dir");
    let copy = dir.path().join("backup.db");
    backup::snapshot_to(lib.conn(), &copy)
        .await
        .expect("snapshot");
    backup::assert_importable(&copy).await.expect("importable");

    let restored = shiranami_db::open(&copy).await.expect("the backup opens");
    let mut conn = restored.pool.acquire().await.expect("the one connection");
    assert_eq!(
        chapter_tracks::owned(&mut conn, MIX)
            .await
            .expect("read")
            .len(),
        1
    );
}
