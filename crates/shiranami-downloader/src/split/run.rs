//! The split itself: download, cut every song, move them into place.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::Deserialize;
use shiranami_core::error::codes::yt_dlp;
use shiranami_core::models::{DownloadChapter, DownloadProgress, DownloadProgressStatus};
use shiranami_core::sync::lock_or_recover as lock;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::download::pull::{pull, staged};
use crate::download::runner::{
    DownloadFailure, DownloadProgressSink, DownloadRequest, YtDlpDownloader,
};
use crate::error::DownloaderError;
use crate::spawn::{ProcessSpec, classify, mix_args};
use crate::split::publish::publish;
use crate::split::ranges::{Range, keep};
use crate::split::staging::Staging;
use crate::split::{names, tags};

/// Songs being encoded at once, across every split. Each is one busy core, and
/// the user is likely listening to something meanwhile.
const CUTS_AT_ONCE: usize = 3;
static CUTS: Semaphore = Semaphore::const_new(CUTS_AT_ONCE);

/// A cut that wrote less than this has a header and no audio: the chapter lies
/// past the end of the video.
const SMALLEST_SONG_BYTES: u64 = 1_024;

/// What yt-dlp reports about the audio it downloaded.
#[derive(Debug, Default, Deserialize)]
struct Source {
    #[serde(default)]
    filepath: String,
    uploader: Option<String>,
    channel: Option<String>,
    upload_date: Option<String>,
    /// Absent when nothing was asked, or the service did not answer.
    sponsorblock_chapters: Option<Vec<Segment>>,
}

/// One part SponsorBlock says is not music, in seconds.
#[derive(Debug, Deserialize)]
struct Segment {
    start_time: f64,
    end_time: f64,
}

/// Download `request` and save `chapters` as separate songs.
///
/// Returns the songs that were written, in order. A chapter that holds no audio
/// is left out rather than failing the others.
pub(crate) async fn split(
    downloader: &YtDlpDownloader,
    request: &DownloadRequest,
    chapters: &[DownloadChapter],
    progress: &dyn DownloadProgressSink,
    cancel: &CancellationToken,
) -> Result<Vec<DownloadChapter>, DownloadFailure> {
    let Some(ffmpeg) = downloader.ffmpeg_program() else {
        return Err(failed(yt_dlp::SPLIT_NEEDS_FFMPEG));
    };
    let staging = Staging::create().await.map_err(DownloadFailure::Failed)?;
    let (source, audio) = fetch(downloader, request, &staging, progress, cancel).await?;

    let talk: Vec<Range> = source
        .sponsorblock_chapters
        .iter()
        .flatten()
        .map(|segment| Range {
            start: to_ms(segment.start_time),
            end: to_ms(segment.end_time),
        })
        .collect();

    let cutter = Cutter {
        downloader,
        ffmpeg: &ffmpeg,
        audio: &audio,
        cover: cover(downloader, &ffmpeg, &staging, &audio, cancel).await,
        mix: tags::Mix {
            title: request.title.clone(),
            channel: source.uploader.or(source.channel).unwrap_or_default(),
            year: source.upload_date.and_then(|date| year(&date)),
        },
        folder: staging.path(),
    };
    let written = cut_all(
        &cutter,
        chapters,
        &keep(chapters, &talk),
        &request.url,
        progress,
        cancel,
    )
    .await?;
    if written.is_empty() {
        return Err(failed(yt_dlp::SPLIT_FAILED));
    }

    let folder = names::folder(
        &request.download_dir,
        &request.title,
        request.youtube_id.as_deref(),
        &request.url,
    );
    let last = chapters.iter().map(|chapter| chapter.index).max();
    let files: Vec<(PathBuf, PathBuf)> = written
        .iter()
        .map(|(chapter, from)| {
            let name = names::song(chapter.index, last.unwrap_or_default(), &chapter.title);
            (from.clone(), folder.join(name))
        })
        .collect();

    match publish(&files, cancel).await {
        Ok(true) => {}
        Ok(false) => return Err(DownloadFailure::Cancelled),
        Err(error) => {
            tracing::error!(%error, "could not save the songs of a split");
            return Err(failed(yt_dlp::SPLIT_FAILED));
        }
    }

    Ok(written
        .into_iter()
        .zip(files)
        .map(|((chapter, _), (_, to))| DownloadChapter {
            file_path: Some(to.to_string_lossy().into_owned()),
            ..chapter.clone()
        })
        .collect())
}

/// Download the untouched audio. Talk is only marked, and only when asked for.
async fn fetch(
    downloader: &YtDlpDownloader,
    request: &DownloadRequest,
    staging: &Staging,
    progress: &dyn DownloadProgressSink,
    cancel: &CancellationToken,
) -> Result<(Source, PathBuf), DownloadFailure> {
    let print_to = staging.path().join("printed.txt");
    let run = async |mark_talk: bool| {
        let argv = mix_args::source(
            &request.url,
            &staging.path().join("source.%(ext)s"),
            &print_to,
            &downloader.ffmpeg,
            mark_talk,
        )
        .map_err(DownloadFailure::Failed)?;
        pull(downloader, &request.url, argv, &print_to, progress, cancel).await
    };

    let mark_talk = request.cut_talk && downloader.sponsorblock.is_well();
    let mut line = run(mark_talk).await?;
    if line.is_none() && mark_talk {
        line = run(false).await?;
    }

    let source: Source = line
        .and_then(|line| serde_json::from_str(&line).ok())
        .unwrap_or_default();
    match staged(staging, &source.filepath) {
        Some(audio) => Ok((source, audio)),
        None => Err(failed(crate::download::runner::UNRESOLVED_PATH)),
    }
}

/// The video's thumbnail as a JPEG. A song without a cover is still a song, so
/// every failure here is `None`.
async fn cover(
    downloader: &YtDlpDownloader,
    ffmpeg: &Path,
    staging: &Staging,
    audio: &Path,
    cancel: &CancellationToken,
) -> Option<PathBuf> {
    let mut entries = tokio::fs::read_dir(staging.path()).await.ok()?;
    let mut image = None;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path != audio && path.file_stem() == audio.file_stem() {
            image = Some(path);
        }
    }

    let jpeg = staging.path().join("cover.jpg");
    let spec = ProcessSpec::capturing(ffmpeg.to_path_buf(), mix_args::cover(&image?, &jpeg));
    match downloader.processes.run(spec, None, cancel).await {
        Ok(output) if output.code == 0 && jpeg.is_file() => Some(jpeg),
        _ => None,
    }
}

/// Everything the cuts of one split share.
struct Cutter<'a> {
    downloader: &'a YtDlpDownloader,
    ffmpeg: &'a Path,
    audio: &'a Path,
    cover: Option<PathBuf>,
    mix: tags::Mix,
    folder: &'a Path,
}

impl Cutter<'_> {
    /// Cut one song. `None` when there was no audio in its range.
    async fn cut(
        &self,
        chapter: &DownloadChapter,
        ranges: &[Range],
        cancel: &CancellationToken,
    ) -> Result<Option<PathBuf>, DownloadFailure> {
        if ranges.is_empty() {
            return Ok(None);
        }
        let output = self.folder.join(format!("song-{}.mp3", chapter.index));
        let argv = mix_args::song(
            self.audio,
            ranges,
            self.cover.as_deref(),
            &tags::song(chapter, &self.mix),
            &output,
        );
        let spec = ProcessSpec::capturing(self.ffmpeg.to_path_buf(), argv);
        let done = match self.downloader.processes.run(spec, None, cancel).await {
            Ok(done) => done,
            Err(error) if error.is_cancelled() => return Err(DownloadFailure::Cancelled),
            Err(error) => {
                tracing::error!(%error, "ffmpeg could not be run");
                return Err(failed(yt_dlp::SPLIT_FAILED));
            }
        };

        let size = tokio::fs::metadata(&output)
            .await
            .map_or(0, |metadata| metadata.len());
        if done.code == 0 && size >= SMALLEST_SONG_BYTES + self.cover_size().await {
            return Ok(Some(output));
        }
        if done.code == 0
            || done
                .stderr
                .contains("Output file does not contain any stream")
        {
            tracing::warn!(
                index = chapter.index,
                "a chapter holds no audio; leaving it out"
            );
            return Ok(None);
        }
        tracing::error!(
            index = chapter.index,
            tail = classify::tail_output(&done.stderr),
            "could not cut a song"
        );
        Err(failed(yt_dlp::SPLIT_FAILED))
    }

    async fn cover_size(&self) -> u64 {
        match &self.cover {
            Some(cover) => tokio::fs::metadata(cover)
                .await
                .map_or(0, |metadata| metadata.len()),
            None => 0,
        }
    }
}

/// Cut every chapter, a few at a time. The first failure stops the rest.
async fn cut_all<'c>(
    cutter: &Cutter<'_>,
    chapters: &'c [DownloadChapter],
    kept: &[Vec<Range>],
    url: &str,
    progress: &dyn DownloadProgressSink,
    cancel: &CancellationToken,
) -> Result<Vec<(&'c DownloadChapter, PathBuf)>, DownloadFailure> {
    let next = AtomicUsize::new(0);
    let finished = AtomicUsize::new(0);
    let songs = Mutex::new(Vec::with_capacity(chapters.len()));
    let failure = Mutex::new(None);
    let stop = cancel.child_token();

    let report = |finished: usize| {
        progress.progress(DownloadProgress {
            url: url.to_owned(),
            progress: percent(finished, chapters.len()),
            status: DownloadProgressStatus::Converting,
            error: None,
        });
    };
    report(0);

    let worker = async || {
        while !stop.is_cancelled() {
            let at = next.fetch_add(1, Ordering::Relaxed);
            let (Some(chapter), Some(ranges)) = (chapters.get(at), kept.get(at)) else {
                break;
            };
            // Never closed, so this only ever waits: for minutes when another
            // split has every slot, which must not make cancelling slow.
            let _permit = tokio::select! {
                biased;
                () = stop.cancelled() => break,
                permit = CUTS.acquire() => permit,
            };
            match cutter.cut(chapter, ranges, &stop).await {
                Ok(Some(path)) => lock(&songs).push((chapter, path)),
                Ok(None) => {}
                Err(error) => {
                    // The first one is the cause; the rest were stopped by it.
                    lock(&failure).get_or_insert(error);
                    stop.cancel();
                    break;
                }
            }
            report(finished.fetch_add(1, Ordering::Relaxed) + 1);
        }
    };
    tokio::join!(worker(), worker(), worker());

    if cancel.is_cancelled() {
        return Err(DownloadFailure::Cancelled);
    }
    if let Some(error) = lock(&failure).take() {
        return Err(error);
    }
    let mut songs = std::mem::take(&mut *lock(&songs));
    songs.sort_by_key(|(chapter, _): &(&DownloadChapter, PathBuf)| chapter.index);
    Ok(songs)
}

fn failed(code: &str) -> DownloadFailure {
    DownloadFailure::Failed(DownloaderError::YtDlp {
        code: code.to_owned(),
    })
}

/// `YYYYMMDD` to `YYYY`.
fn year(date: &str) -> Option<String> {
    date.get(..4)
        .filter(|year| year.bytes().all(|byte| byte.is_ascii_digit()))
        .map(str::to_owned)
}

#[allow(
    clippy::cast_precision_loss,
    reason = "a count of chapters is far below 2^52"
)]
fn percent(finished: usize, total: usize) -> f64 {
    finished as f64 / total.max(1) as f64 * 100.0
}

/// Seconds to milliseconds, for times that come from outside. A float cast
/// saturates and turns NaN into 0, so no value here can panic.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "saturating is the intended behaviour"
)]
pub(crate) fn to_ms(seconds: f64) -> u32 {
    (seconds * 1_000.0).round() as u32
}
