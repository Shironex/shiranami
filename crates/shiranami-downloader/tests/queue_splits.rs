//! A split in the queue: one row, many songs.

#[path = "support/queue.rs"]
mod support;

use std::sync::Arc;

use shiranami_core::models::{DownloadChapter, DownloadQueueStatus, EnqueueDownloadInput};
use shiranami_downloader::queue::{Effect, QueueState};
use support::{ControllableRunner, FakePersistence, RecordingSink, queue, seed_item, until};

const URL: &str = "https://example.com/mix";

fn chapters() -> Vec<DownloadChapter> {
    (1..=2)
        .map(|index| DownloadChapter {
            index,
            title: format!("Song {index}"),
            start_ms: (index - 1) * 1_000,
            end_ms: index * 1_000,
            file_path: None,
        })
        .collect()
}

fn split() -> EnqueueDownloadInput {
    EnqueueDownloadInput {
        url: URL.to_owned(),
        title: "Mix".to_owned(),
        chapters: Some(chapters()),
        ..EnqueueDownloadInput::default()
    }
}

#[tokio::test]
async fn a_finished_split_is_one_row_with_every_song_and_is_kept_for_the_import() {
    let persistence = Arc::new(FakePersistence::empty());
    let runner = Arc::new(ControllableRunner::default());
    let queue = queue(
        Arc::clone(&persistence),
        Arc::clone(&runner),
        Arc::new(RecordingSink::default()),
    );
    let id = queue.enqueue(split()).await;
    runner.wait_for(1).await;
    assert_eq!(
        queue.enqueue(split()).await,
        id,
        "asking again while it runs gives the same row"
    );
    runner.with(0, |run| run.resolve("/music/Mix"));
    until(|| queue.snapshot().items[0].status == DownloadQueueStatus::Done).await;

    let snapshot = queue.snapshot();
    assert_eq!(snapshot.items.len(), 1);
    assert_eq!(snapshot.items[0].file_path, None);
    let songs = snapshot.items[0].chapters.clone().expect("the songs");
    let paths: Vec<_> = songs
        .iter()
        .filter_map(|song| song.file_path.as_deref())
        .collect();
    assert_eq!(paths, ["/music/Mix/1.mp3", "/music/Mix/2.mp3"]);

    until(|| {
        persistence
            .calls()
            .upserted
            .last()
            .is_some_and(|item| item.chapters.as_ref() == Some(&songs))
    })
    .await;
}

#[tokio::test]
async fn a_split_waiting_at_a_restart_resumes_as_a_split() {
    let mut waiting = seed_item("a", URL, DownloadQueueStatus::Queued, 1);
    waiting.chapters = Some(chapters());
    let runner = Arc::new(ControllableRunner::default());
    let queue = queue(
        Arc::new(FakePersistence::new(vec![waiting], false)),
        Arc::clone(&runner),
        Arc::new(RecordingSink::default()),
    );
    queue.hydrate_and_resume().await;
    runner.wait_for(1).await;
    runner.with(0, |run| run.resolve("/music/Mix"));
    until(|| queue.snapshot().items[0].status == DownloadQueueStatus::Done).await;

    let songs = queue.snapshot().items[0].chapters.clone();
    assert_eq!(songs.map(|songs| songs.len()), Some(2));
}

#[test]
fn cutting_reports_progress_and_only_its_start_flushes_at_once() {
    let mut state = QueueState::new();
    state.enqueue(split(), "a".to_owned(), 1);

    assert_eq!(state.on_converting("a", 0.0), vec![Effect::Broadcast]);
    assert_eq!(
        state.on_converting("a", 50.0),
        vec![Effect::BroadcastProgress]
    );
    assert_eq!(state.get("a").map(|item| item.progress), Some(50.0));
}

#[test]
fn a_failed_split_retries_with_the_same_chapters() {
    let mut state = QueueState::new();
    state.enqueue(split(), "a".to_owned(), 1);
    state.finish_error("a", "yt_dlp_split_failed".to_owned(), 2);
    assert_eq!(state.unfinished_split(URL), None);
    state.retry("a", 3);

    assert_eq!(state.unfinished_split(URL), Some("a"));
    assert_eq!(
        state.get("a").and_then(|item| item.chapters.clone()),
        Some(chapters())
    );
}
