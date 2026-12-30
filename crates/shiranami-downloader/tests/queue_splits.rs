//! A split in the queue: one row, many songs.

#[path = "support/queue.rs"]
mod support;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use shiranami_core::models::{
    DownloadChapter, DownloadQueueItem, DownloadQueueStatus, EnqueueDownloadInput,
};
use shiranami_downloader::download::DownloadRunner;
use shiranami_downloader::queue::{DownloadQueue, Effect, QueuePersistence, QueueState};
use support::{
    ControllableRunner, FakePersistence, FixedDirectory, RecordingSink, queue, seed_item, until,
};
use tokio::sync::Notify;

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

/// The ids a transition asked to start.
fn started(effects: &[Effect]) -> Vec<&str> {
    effects
        .iter()
        .filter_map(|effect| match effect {
            Effect::Start(id) => Some(id.as_str()),
            _ => None,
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

/// Every way a failed split starts again: one by one, all at once, and after a
/// restart that finds two rows of one video.
#[test]
fn two_splits_of_one_video_never_run_together() {
    let failed_twice = || {
        let mut state = QueueState::new();
        for id in ["a", "b"] {
            state.enqueue(split(), id.to_owned(), 1);
            state.finish_error(id, "yt_dlp_split_failed".to_owned(), 2);
        }
        state
    };

    let mut one_by_one = failed_twice();
    let mut effects = one_by_one.retry("a", 3);
    effects.extend(one_by_one.retry("b", 3));
    assert_eq!(started(&effects), ["a"]);

    let mut at_once = failed_twice();
    assert_eq!(started(&at_once.retry_all_failed(3)), ["a"]);

    let mut restarted = QueueState::new();
    let rows = ["a", "b"].map(|id| {
        let mut row = seed_item(id, URL, DownloadQueueStatus::Queued, 1);
        row.chapters = Some(chapters());
        row
    });
    assert_eq!(started(&restarted.hydrate(rows.to_vec(), false)), ["a"]);

    // The other one waits without holding up the queue, then has its turn.
    let song = EnqueueDownloadInput {
        url: "https://example.com/song".to_owned(),
        ..EnqueueDownloadInput::default()
    };
    assert_eq!(started(&at_once.enqueue(song, "c".to_owned(), 4)), ["c"]);
    for mut state in [one_by_one, at_once, restarted] {
        assert_eq!(started(&state.finish_split("a", chapters(), 5)), ["b"]);
    }
}

#[tokio::test]
async fn closing_the_app_stops_a_split_and_keeps_its_row_for_the_next_start() {
    let persistence = Arc::new(FakePersistence::empty());
    let runner = Arc::new(ControllableRunner::default());
    let queue = queue(
        Arc::clone(&persistence),
        Arc::clone(&runner),
        Arc::new(RecordingSink::default()),
    );
    queue.enqueue(split()).await;
    runner.wait_for(1).await;

    assert!(
        !queue.shut_down(Duration::from_millis(20)).await,
        "it waits, but not for ever"
    );
    assert!(runner.all_cancelled());
    runner.with(0, support::Run::cancelled);
    assert!(queue.shut_down(Duration::from_secs(2)).await);

    let calls = persistence.calls();
    assert_eq!(calls.upserted.len(), 1);
    assert!(calls.removed.is_empty(), "a cancel would have dropped it");
}

/// Its row is the only record of which songs still have to be imported.
#[test]
fn a_split_with_songs_left_to_import_stays_until_the_user_gives_up_on_it() {
    let finished = || {
        let mut state = QueueState::new();
        state.enqueue(split(), "a".to_owned(), 1);
        state.finish_split("a", chapters(), 2);
        state
    };
    let forgets = |effects: &[Effect]| {
        effects.contains(&Effect::Forget("a".to_owned()))
            || effects.contains(&Effect::ForgetMany(vec!["a".to_owned()]))
    };

    let mut state = finished();
    assert!(!forgets(&state.clear_completed()), "the import is running");
    state.mark_unimported("a", 1);
    assert!(!forgets(&state.clear_completed()));
    assert_eq!(state.get("a").and_then(|item| item.unimported), Some(1));
    assert!(forgets(&state.cancel("a", 3)));
    assert!(state.get("a").is_none());

    let mut state = finished();
    assert!(forgets(&state.mark_imported(&["a".to_owned()])));
    assert!(state.mark_unimported("a", 1).is_empty(), "too late");
    assert!(state.cancel("a", 3).is_empty(), "it is only a finished row");
    assert!(forgets(&state.clear_completed()));
    assert!(state.get("a").is_none());

    let mut row = seed_item("a", URL, DownloadQueueStatus::Done, 1);
    row.chapters = Some(chapters());
    let mut restarted = QueueState::new();
    restarted.hydrate(vec![row], false);
    assert!(!forgets(&restarted.clear_completed()));
}

/// Importing a file that is gone would add a track that cannot be played, and
/// would try again at every start.
#[tokio::test]
async fn a_restart_does_not_bring_back_songs_that_were_deleted() {
    let temp = tempfile::tempdir().expect("a temporary directory");
    let songs_in = |folder: &str| {
        let mut songs = chapters();
        for song in &mut songs {
            let path = temp.path().join(folder).join(format!("{}.mp3", song.index));
            song.file_path = Some(path.to_string_lossy().into_owned());
        }
        songs
    };
    std::fs::create_dir(temp.path().join("some")).expect("create");
    std::fs::write(temp.path().join("some/2.mp3"), "").expect("write");

    let rows = ["some", "none", "unplugged/disk"].map(|id| {
        let mut row = seed_item(id, URL, DownloadQueueStatus::Done, 1);
        row.chapters = Some(songs_in(id));
        row
    });
    let persistence = Arc::new(FakePersistence::new(rows.to_vec(), false));
    let queue = queue(
        Arc::clone(&persistence),
        Arc::new(ControllableRunner::default()),
        Arc::new(RecordingSink::default()),
    );
    queue.hydrate_and_resume().await;

    let items = queue.snapshot().items;
    assert_eq!(items.len(), 1);
    let left = items[0].chapters.iter().flatten().map(|song| song.index);
    assert_eq!(left.collect::<Vec<_>>(), [2]);
    assert_eq!(persistence.calls().removed, ["none"]);
}

/// Persistence that has read its rows, but takes until `answer` to return them.
struct SlowPersistence {
    rows: FakePersistence,
    asked: Notify,
    answer: Notify,
}

#[async_trait::async_trait]
impl QueuePersistence for SlowPersistence {
    async fn load(&self) -> shiranami_downloader::Result<Vec<DownloadQueueItem>> {
        let rows = self.rows.load().await;
        self.asked.notify_one();
        self.answer.notified().await;
        rows
    }
    async fn upsert(&self, item: &DownloadQueueItem) -> shiranami_downloader::Result<()> {
        self.rows.upsert(item).await
    }
    async fn remove(&self, id: &str) -> shiranami_downloader::Result<()> {
        self.rows.remove(id).await
    }
    async fn remove_many(&self, ids: &[String]) -> shiranami_downloader::Result<()> {
        self.rows.remove_many(ids).await
    }
    async fn clear(&self) -> shiranami_downloader::Result<()> {
        self.rows.clear().await
    }
    async fn is_paused(&self) -> bool {
        self.rows.is_paused().await
    }
    async fn set_paused(&self, paused: bool) {
        self.rows.set_paused(paused).await;
    }
}

#[tokio::test]
async fn a_download_added_while_the_old_ones_are_read_is_kept() {
    let old = seed_item(
        "old",
        "https://example.com/old",
        DownloadQueueStatus::Queued,
        1,
    );
    let persistence = Arc::new(SlowPersistence {
        rows: FakePersistence::new(vec![old], false),
        asked: Notify::new(),
        answer: Notify::new(),
    });
    let runner = Arc::new(ControllableRunner::default());
    let queue = DownloadQueue::new(
        Arc::clone(&persistence) as Arc<dyn QueuePersistence>,
        Arc::clone(&runner) as Arc<dyn DownloadRunner>,
        Arc::new(RecordingSink::default()),
        Arc::new(FixedDirectory(PathBuf::from("/tmp/downloads"))),
    );

    let new = async {
        persistence.asked.notified().await;
        let id = queue.enqueue(split()).await;
        runner.wait_for(1).await;
        persistence.answer.notify_one();
        id
    };
    let ((), new) = tokio::join!(queue.hydrate_and_resume(), new);
    runner.wait_for(2).await;

    let ids: Vec<_> = queue
        .snapshot()
        .items
        .into_iter()
        .map(|item| item.id)
        .collect();
    assert_eq!(ids, ["old", new.as_str()]);
    assert_eq!(runner.urls(), [URL, "https://example.com/old"]);
}

/// The rows read may already hold what was added meanwhile, as it was then.
#[test]
fn a_row_read_too_early_never_starts_a_download_again() {
    let row = |id| seed_item(id, URL, DownloadQueueStatus::Queued, 1);
    let mut state = QueueState::new();
    for id in ["running", "gone"] {
        state.enqueue(EnqueueDownloadInput::default(), id.to_owned(), 0);
    }
    state.finish_done("gone", "/m/a.mp3".to_owned(), 1);
    state.mark_imported(&["gone".to_owned()]);
    state.clear_completed();

    let effects = state.hydrate(vec![row("old"), row("running"), row("gone")], false);
    assert_eq!(started(&effects), ["old"]);
    let ids: Vec<_> = state
        .snapshot()
        .items
        .into_iter()
        .map(|item| item.id)
        .collect();
    assert_eq!(ids, ["old", "running"]);
}
