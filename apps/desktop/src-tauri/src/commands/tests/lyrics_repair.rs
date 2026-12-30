//! A repair against the automatic sources, through the command bodies: the fetch
//! honours it, and a pick made while a lookup is in flight keeps any lyric file
//! off the disk.

use super::*;
use crate::commands::lyrics::{FetchArgs, fetch_for, save_batch_for};
use crate::state::{AppState, Deferred, tests::state_over_with};
use shiranami_core::models::TrackCreateInput;
use shiranami_db::repo::tracks;
use shiranami_integrations::lyrics::{LrclibClient, LyricsBatchTrack, LyricsPolicy, LyricsService};
use shiranami_net::HttpClient;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

/// Opted in to saving, with every path allowed.
struct Saving;

impl LyricsPolicy for Saving {
    fn is_local_resolution_allowed(&self, _path: &Path) -> bool {
        true
    }

    fn prefer_synced_from_lrclib(&self) -> bool {
        false
    }

    fn should_save_fetched_lyrics(&self) -> bool {
        true
    }

    fn is_lyrics_write_allowed(&self, _path: &Path) -> bool {
        true
    }
}

struct Library {
    directory: tempfile::TempDir,
    listener: TcpListener,
    state: AppState,
    track_id: String,
}

impl Library {
    async fn new() -> Self {
        let directory = tempfile::tempdir().expect("a temp dir");
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
        let address = listener.local_addr().expect("an address");
        let service = LyricsService::new(
            LrclibClient::with_base(
                HttpClient::new().expect("the shared client builds"),
                format!("http://{address}"),
            ),
            Arc::new(Saving),
        );
        let state = state_over_with(
            directory.path(),
            Deferred {
                lyrics: Some(Arc::new(service)),
                ..Deferred::default()
            },
        )
        .await;
        let track_id = tracks::add(
            &mut *state.conn().await.expect("a connection"),
            &TrackCreateInput {
                file_path: "/music/a.mp3".to_owned(),
                title: "Song".to_owned(),
                ..TrackCreateInput::default()
            },
        )
        .await
        .expect("insert")
        .expect("a row")
        .id;

        Self {
            directory,
            listener,
            state,
            track_id,
        }
    }

    fn audio(&self) -> PathBuf {
        self.directory.path().join("Song.mp3")
    }

    fn sidecar(&self) -> PathBuf {
        self.audio().with_extension("lrc")
    }

    /// Answer one lookup with a timed hit, the user picking another result
    /// while the request is still unanswered.
    async fn answer_after_a_pick(&self) {
        let (mut stream, _) = self.listener.accept().await.expect("a request");
        let _ = stream.read(&mut [0_u8; 2048]).await.expect("its head");

        lyrics_repairs::set_content(
            &mut *self.state.conn().await.expect("a connection"),
            &self.track_id,
            LyricsChoice::Picked,
            Some("[00:01.00]Mine"),
            None,
        )
        .await
        .expect("the pick");

        let body = serde_json::json!({ "syncedLyrics": "[00:01.00]Automatic" }).to_string();
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream
            .write_all(reply.as_bytes())
            .await
            .expect("the answer");
    }

    fn fetch_args(&self) -> FetchArgs {
        FetchArgs {
            title: "Song".to_owned(),
            artist: "Artist".to_owned(),
            file_path: Some(self.audio().display().to_string()),
            track_id: Some(self.track_id.clone()),
            ..FetchArgs::default()
        }
    }

    fn batch_track(&self) -> LyricsBatchTrack {
        LyricsBatchTrack {
            id: self.track_id.clone(),
            file_path: self.audio().display().to_string(),
            title: "Song".to_owned(),
            artist: "Artist".to_owned(),
            album: None,
            duration_seconds: None,
        }
    }

    async fn run_batch(&self) -> (usize, usize) {
        let service = self.state.deferred().lyrics.clone().expect("installed");
        let summary = save_batch_for(
            &self.state,
            &service,
            vec![self.batch_track()],
            &CancellationToken::new(),
            &|_| {},
        )
        .await
        .expect("a run");
        (summary.saved, summary.skipped)
    }
}

#[tokio::test]
async fn a_fetch_answers_with_the_pick_and_asks_nobody() {
    let library = Library::new().await;
    lyrics_repairs::set_content(
        &mut *library.state.conn().await.expect("a connection"),
        &library.track_id,
        LyricsChoice::Picked,
        Some("[00:01.00]Mine"),
        None,
    )
    .await
    .expect("the pick");

    // Nothing serves the socket, so reaching for the directory would not end.
    let found = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        fetch_for(&library.state, library.fetch_args()),
    )
    .await
    .expect("no request is made")
    .expect("the repair answers");

    assert_eq!(found.synced.expect("timed")[0].text, "Mine");
}

#[tokio::test]
async fn a_pick_made_during_a_fetch_lookup_leaves_no_lyric_file() {
    let library = Library::new().await;

    let (found, ()) = tokio::join!(
        fetch_for(&library.state, library.fetch_args()),
        library.answer_after_a_pick(),
    );

    assert!(found.expect("the lookup still answers").synced.is_some());
    assert!(!library.sidecar().exists());
}

#[tokio::test]
async fn a_pick_made_during_a_batch_lookup_leaves_no_lyric_file() {
    let library = Library::new().await;

    let (counts, ()) = tokio::join!(library.run_batch(), library.answer_after_a_pick());

    assert_eq!(counts, (0, 1));
    assert!(!library.sidecar().exists());
}

#[tokio::test]
async fn the_batch_leaves_an_already_repaired_track_alone() {
    let library = Library::new().await;
    lyrics_repairs::set_content(
        &mut *library.state.conn().await.expect("a connection"),
        &library.track_id,
        LyricsChoice::None,
        None,
        None,
    )
    .await
    .expect("the choice");

    let counts = tokio::time::timeout(std::time::Duration::from_secs(5), library.run_batch())
        .await
        .expect("no lookup is made");

    assert_eq!(counts, (0, 1));
}
