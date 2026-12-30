//! Resolving the written path, and refusing to run over a pending tool swap.

use super::*;

#[tokio::test]
async fn the_last_printed_path_wins() {
    let temp = tempfile::tempdir().expect("a temporary directory");
    let downloaded = temp.path().join("Track.mp3");
    tokio::fs::write(&downloaded, b"audio")
        .await
        .expect("write the downloaded file");

    let print_to = temp.path().join("print.txt");
    tokio::fs::write(
        &print_to,
        format!(
            "{}\n{}\n\n",
            temp.path().join("Track.webm").display(),
            downloaded.display()
        ),
    )
    .await
    .expect("write the print file");

    assert_eq!(
        resolve_written_path(&print_to).await,
        Some(downloaded),
        "post-processing appends a second line — the last one is the file \
         that still exists"
    );
}

#[tokio::test]
async fn a_path_that_does_not_exist_resolves_to_nothing() {
    let temp = tempfile::tempdir().expect("a temporary directory");
    let print_to = temp.path().join("print.txt");
    tokio::fs::write(&print_to, "/nowhere/at/all.mp3\n")
        .await
        .expect("write the print file");

    assert_eq!(resolve_written_path(&print_to).await, None);
}

#[tokio::test]
async fn an_absent_or_empty_print_file_resolves_to_nothing() {
    let temp = tempfile::tempdir().expect("a temporary directory");

    assert_eq!(
        resolve_written_path(&temp.path().join("never-written.txt")).await,
        None
    );

    let empty = temp.path().join("empty.txt");
    tokio::fs::write(&empty, "  \n\n")
        .await
        .expect("write the print file");
    assert_eq!(resolve_written_path(&empty).await, None);
}

/// Counts spawns and fails each one, so a test can see whether yt-dlp ran.
#[derive(Default)]
struct Counting(std::sync::atomic::AtomicUsize);

#[async_trait::async_trait]
impl ProcessRunner for Counting {
    async fn run(
        &self,
        spec: ProcessSpec,
        _lines: Option<&(dyn LineSink + '_)>,
        _cancel: &CancellationToken,
    ) -> Result<crate::spawn::ProcessOutput, ProcessError> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Err(ProcessError::Spawn {
            program: spec.program,
            source: std::io::Error::other("not a real yt-dlp"),
        })
    }
}

struct Silent;

impl DownloadProgressSink for Silent {
    fn progress(&self, _event: DownloadProgress) {}
}

#[tokio::test]
async fn a_pending_swap_of_either_tool_refuses_the_download_before_spawning() {
    let temp = tempfile::tempdir().expect("a temporary directory");
    let yt_dlp = temp.path().join("yt-dlp");
    let ffmpeg = temp.path().join("ffmpeg");
    let request = DownloadRequest {
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_owned(),
        download_dir: temp.path().to_path_buf(),
        title: String::new(),
        youtube_id: None,
        cut_talk: false,
    };

    for pending in [&yt_dlp, &ffmpeg] {
        let marker = crate::bin::swap::marker_path(pending);
        tokio::fs::write(&marker, "11")
            .await
            .expect("write the marker");

        let processes = std::sync::Arc::new(Counting::default());
        let runner = YtDlpDownloader::new(
            std::sync::Arc::clone(&processes) as std::sync::Arc<dyn ProcessRunner>,
            yt_dlp.clone(),
            FfmpegAvailability::Managed(temp.path().to_path_buf()),
            vec![yt_dlp.clone(), ffmpeg.clone()],
        );

        let outcome = runner
            .download(&request, &Silent, &CancellationToken::new())
            .await;
        let Err(DownloadFailure::Failed(DownloaderError::InstallFailed { message })) = outcome
        else {
            panic!("expected the swap refusal, got {outcome:?}");
        };
        assert_eq!(message, crate::bin::swap::SWAP_PENDING);
        assert!(
            !classify::failure_kind(&message).suggests_outdated_yt_dlp(),
            "a refusal must not make the updater retry it as a stale yt-dlp"
        );
        assert_eq!(
            processes.0.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "{} pending: nothing may spawn",
            pending.display()
        );

        tokio::fs::remove_file(&marker)
            .await
            .expect("remove the marker");
    }

    let processes = std::sync::Arc::new(Counting::default());
    let runner = YtDlpDownloader::new(
        std::sync::Arc::clone(&processes) as std::sync::Arc<dyn ProcessRunner>,
        yt_dlp.clone(),
        FfmpegAvailability::Managed(temp.path().to_path_buf()),
        vec![yt_dlp, ffmpeg],
    );
    let _ = runner
        .download(&request, &Silent, &CancellationToken::new())
        .await;
    assert_eq!(
        processes.0.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "with no swap pending the download runs"
    );
}
