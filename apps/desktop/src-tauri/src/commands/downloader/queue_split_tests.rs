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

/// What makes the songs show as owned the next time the mix is looked at.
#[tokio::test]
async fn importing_a_split_records_which_mix_its_songs_came_from() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let state = crate::state::tests::state_over(dir.path()).await;
    {
        let mut conn = state.conn().await.expect("acquire");
        shiranami_db::repo::tracks::add(
            &mut conn,
            &shiranami_core::models::TrackCreateInput {
                file_path: "/music/Mix/01.mp3".to_owned(),
                title: "Song 1".to_owned(),
                ..shiranami_core::models::TrackCreateInput::default()
            },
        )
        .await
        .expect("a track is inserted");
    }

    let harness = harness(dir.path());
    let id = harness
        .queue
        .enqueue(EnqueueDownloadInput {
            youtube_id: Some("abcdefghijk".to_owned()),
            chapters: Some(vec![chapter(1)]),
            ..input("https://youtu.be/abcdefghijk")
        })
        .await;
    let mut snapshot = harness.queue.snapshot();
    if let Some(songs) = &mut snapshot.items[0].chapters {
        songs[0].file_path = Some("/music/Mix/01.mp3".to_owned());
    }
    harness.queue.cancel_all().await;

    record_songs(&state, &snapshot, &["another".to_owned()]).await;
    let mut conn = state.conn().await.expect("acquire");
    let owned = chapter_tracks::owned(&mut conn, "abcdefghijk").await;
    assert!(owned.expect("read").is_empty(), "only the named rows");
    drop(conn);

    record_songs(&state, &snapshot, &[id]).await;
    let mut conn = state.conn().await.expect("acquire");
    let owned = chapter_tracks::owned(&mut conn, "abcdefghijk")
        .await
        .expect("read");
    assert_eq!(owned.len(), 1);
    assert_eq!((owned[0].start_ms, owned[0].end_ms), (1_000, 2_000));
}
