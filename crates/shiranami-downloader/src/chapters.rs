//! Finding a video's chapters before it is downloaded.
//!
//! One metadata request, no media. The titles that come back are untrusted text
//! and are treated as such where they are used ([`crate::split::names`]).

use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use shiranami_core::models::DownloadChapter;
use tokio_util::sync::CancellationToken;

use crate::error::{DownloaderError, Result};
use crate::spawn::{ProcessRunner, ProcessSpec, classify, mix_args};
use crate::split::to_ms;

/// The user is waiting to choose. Past this the download simply stays one file.
const PATIENCE: Duration = Duration::from_secs(45);

/// More than any real video has, and a bound on what the queue has to store.
pub const MOST_CHAPTERS: usize = 1_000;

#[derive(Debug, Deserialize)]
struct Video {
    duration: Option<f64>,
    chapters: Option<Vec<RawChapter>>,
}

#[derive(Debug, Deserialize)]
struct RawChapter {
    title: Option<String>,
    start_time: Option<f64>,
    end_time: Option<f64>,
}

/// The chapters of the video at `url`, in order. Empty when there are fewer
/// than two, because one song is what an ordinary download already gives.
///
/// # Errors
///
/// When yt-dlp cannot read the video, is cancelled, or takes too long.
pub async fn find(
    processes: &dyn ProcessRunner,
    yt_dlp_path: &Path,
    url: &str,
    cancel: &CancellationToken,
) -> Result<Vec<DownloadChapter>> {
    let spec = ProcessSpec::capturing(yt_dlp_path.to_path_buf(), mix_args::chapters(url)?)
        .with_timeout(PATIENCE);
    let output =
        processes
            .run(spec, None, cancel)
            .await
            .map_err(|source| DownloaderError::Process {
                operation: "look for chapters",
                source,
            })?;
    if output.code != 0 {
        return Err(DownloaderError::YtDlp {
            code: classify::classify_failure(&format!("{}\n{}", output.stdout, output.stderr)),
        });
    }
    Ok(read(&output.stdout))
}

/// Read the printed JSON. Anything unreadable is a video without chapters.
fn read(stdout: &str) -> Vec<DownloadChapter> {
    let Some(video) = stdout
        .lines()
        .find_map(|line| serde_json::from_str::<Video>(line).ok())
    else {
        return Vec::new();
    };

    let mut chapters: Vec<DownloadChapter> = video
        .chapters
        .unwrap_or_default()
        .into_iter()
        .filter_map(|chapter| {
            Some(DownloadChapter {
                index: 0,
                title: named(chapter.title),
                start_ms: to_ms(chapter.start_time?),
                end_ms: to_ms(chapter.end_time.or(video.duration)?),
                file_path: None,
            })
        })
        .filter(|chapter| chapter.end_ms > chapter.start_ms)
        .take(MOST_CHAPTERS)
        .collect();

    if chapters.len() < 2 {
        return Vec::new();
    }
    chapters.sort_by_key(|chapter| chapter.start_ms);
    for (index, chapter) in (1..).zip(&mut chapters) {
        chapter.index = index;
    }
    chapters
}

/// The title, or nothing when yt-dlp made one up for a chapter without one.
fn named(title: Option<String>) -> String {
    title
        .filter(|title| !title.starts_with("<Untitled Chapter "))
        .map(|title| title.trim().to_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chapters_are_numbered_in_order_and_unnamed_ones_are_empty() {
        let chapters = read(
            r#"{"id":"x","duration":30.5,"chapters":[
                {"start_time":10,"end_time":null,"title":"Last"},
                {"start_time":0,"end_time":10.0,"title":"<Untitled Chapter 1>"},
                {"start_time":5,"end_time":5,"title":"no length"}]}"#
                .replace('\n', " ")
                .as_str(),
        );

        assert_eq!(chapters.len(), 2);
        assert_eq!((chapters[0].index, chapters[0].title.as_str()), (1, ""));
        assert_eq!((chapters[1].index, chapters[1].end_ms), (2, 30_500));
    }

    #[test]
    fn nothing_to_split_reads_as_no_chapters() {
        for stdout in [
            "",
            "not json",
            r#"{"duration":30,"chapters":null}"#,
            r#"{"duration":null}"#,
            r#"{"duration":30,"chapters":[{"start_time":0,"end_time":30,"title":"All"}]}"#,
        ] {
            assert!(read(stdout).is_empty(), "{stdout}");
        }
    }

    #[test]
    fn absurd_times_do_not_panic() {
        assert!(
            read(
                r#"{"duration":1,"chapters":[{"start_time":-5,"end_time":1e300,"title":"a"},{"start_time":1e300,"end_time":1e301,"title":"b"}]}"#
            )
            .is_empty()
        );
    }
}
