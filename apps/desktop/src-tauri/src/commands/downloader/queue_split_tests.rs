//! Downloads split into songs, through the `downloader:queue-*` channels.
//! Beside `queue_tests.rs`, whose harness they share, to keep both under the
//! module-shape cap.

use super::tests::{harness, input};
use super::*;
use shiranami_core::error::codes;

fn chapter(index: u32) -> DownloadChapter {
    DownloadChapter {
        index,
        title: format!("Song {index}"),
        start_ms: index * 1_000,
        end_ms: (index + 1) * 1_000,
        file_path: None,
    }
}

#[test]
fn a_split_needs_real_chapters_and_no_batch() {
    let split = |chapters| EnqueueDownloadInput {
        chapters: Some(chapters),
        ..input("https://youtu.be/abc")
    };
    assert!(validate_enqueue(&split(vec![chapter(1), chapter(2)])).is_ok());

    let changed = |change: fn(&mut DownloadChapter)| {
        let mut chapter = chapter(1);
        change(&mut chapter);
        split(vec![chapter])
    };
    for refused in [
        split(Vec::new()),
        split(vec![chapter(1), chapter(1)]),
        split((0..=1_000).map(chapter).collect()),
        changed(|chapter| chapter.end_ms = chapter.start_ms),
        changed(|chapter| chapter.title = "x".repeat(5_000)),
        changed(|chapter| chapter.file_path = Some("/etc/passwd".to_owned())),
        EnqueueDownloadInput {
            batch_id: Some("b".to_owned()),
            batch_index: Some(0),
            ..split(vec![chapter(1)])
        },
    ] {
        let error = validate_enqueue(&refused).expect_err("refused");
        assert_eq!(error.code, codes::validation::BAD_REQUEST);
    }
}

/// One song that could not be imported must not cost the others their record,
/// and is worth a retry only while its file is still there.
#[tokio::test]
async fn every_imported_song_is_recorded_and_only_the_missing_ones_are_waited_for() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let state = crate::state::tests::state_over(dir.path()).await;
    let harness = harness(dir.path());
    let id = harness
        .queue
        .enqueue(EnqueueDownloadInput {
            youtube_id: Some("abcdefghijk".to_owned()),
            chapters: Some((1..=3).map(chapter).collect()),
            ..input("https://youtu.be/abcdefghijk")
        })
        .await;
    let mut snapshot = harness.queue.snapshot();
    harness.queue.cancel_all().await;

    // The first is in the library, the second only on disk, the third deleted.
    let path = |index: u32| {
        dir.path()
            .join(format!("{index}.mp3"))
            .to_string_lossy()
            .into_owned()
    };
    for song in snapshot.items[0].chapters.iter_mut().flatten() {
        song.file_path = Some(path(song.index));
    }
    std::fs::write(path(2), "").expect("write");
    let import = async |index: u32| {
        let mut conn = state.conn().await.expect("acquire");
        let input = shiranami_core::models::TrackCreateInput {
            file_path: path(index),
            title: format!("Song {index}"),
            ..shiranami_core::models::TrackCreateInput::default()
        };
        tracks::add(&mut conn, &input).await.expect("inserted");
    };
    let recorded = async || {
        let mut conn = state.conn().await.expect("acquire");
        let owned = chapter_tracks::owned(&mut conn, "abcdefghijk").await;
        let parts = owned.expect("read").into_iter();
        parts.map(|part| part.start_ms).collect::<Vec<_>>()
    };
    import(1).await;

    let other = settle_songs(&state, &snapshot, &["another".to_owned()]).await;
    assert!(other.is_empty() && recorded().await.is_empty());

    let ids = [id.clone()];
    assert_eq!(settle_songs(&state, &snapshot, &ids).await, [(id, 1)]);
    assert_eq!(recorded().await, [1_000]);

    import(2).await;
    assert!(settle_songs(&state, &snapshot, &ids).await.is_empty());
    assert_eq!(recorded().await, [1_000, 2_000]);
}
