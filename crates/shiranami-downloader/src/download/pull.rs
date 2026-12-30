//! Running yt-dlp inside a work folder, and doing without SponsorBlock when it
//! is unwell.
//!
//! Leaving talk out must never cost the user the download. yt-dlp does not make
//! that easy, so three answers of its are read here (seen with 2026.07.04):
//!
//! - the service cannot be reached: the file is written and its path printed,
//!   but the exit status is 1. The printed line is believed, not the status;
//! - the service answers with something that is not JSON: yt-dlp crashes before
//!   it downloads anything. The caller is told to try again without it;
//! - anything else is an ordinary failure.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tokio_util::sync::CancellationToken;

use crate::bin::install::remove_quietly;
use crate::download::runner::{
    DownloadFailure, DownloadProgressSink, Observer, UNRESOLVED_PATH, YtDlpDownloader, last_line,
};
use crate::error::DownloaderError;
use crate::spawn::{ProcessSpec, classify, mix_args};
use crate::split::publish::publish;
use crate::split::staging::Staging;

/// What yt-dlp prints before it asks SponsorBlock.
const ASKING: &str = "[SponsorBlock]";

/// Run `argv` and return the last line it printed to `print_to`.
///
/// `None` means SponsorBlock broke the run before anything was downloaded.
pub(crate) async fn pull(
    downloader: &YtDlpDownloader,
    url: &str,
    argv: Vec<String>,
    print_to: &Path,
    progress: &dyn DownloadProgressSink,
    cancel: &CancellationToken,
) -> Result<Option<String>, DownloadFailure> {
    let observer = Observer {
        url,
        sink: progress,
        destinations: Mutex::default(),
    };
    let spec = ProcessSpec::capturing(downloader.yt_dlp_path.clone(), argv);
    let outcome = downloader
        .processes
        .run(spec, Some(&observer), cancel)
        .await;
    let printed = last_line(print_to).await;
    remove_quietly(print_to).await;

    let output = match outcome {
        Ok(output) => output,
        Err(error) if error.is_cancelled() => return Err(DownloadFailure::Cancelled),
        Err(source) => {
            return Err(DownloadFailure::Failed(DownloaderError::Process {
                operation: "run yt-dlp",
                source,
            }));
        }
    };
    let said = format!("{}\n{}", output.stdout, output.stderr);

    if printed.is_some() {
        if output.code != 0 {
            tracing::warn!(
                url,
                tail = classify::tail_output(&said),
                "downloaded, but SponsorBlock could not be asked"
            );
        }
        return Ok(printed);
    }
    if output.stdout.contains(ASKING) {
        tracing::warn!(
            url,
            tail = classify::tail_output(&said),
            "yt-dlp stopped after asking SponsorBlock; trying without it"
        );
        return Ok(None);
    }
    if output.code == 0 {
        return Err(DownloadFailure::Failed(DownloaderError::InstallFailed {
            message: UNRESOLVED_PATH.to_owned(),
        }));
    }

    let code = classify::classify_failure(&said);
    tracing::error!(
        url,
        code = output.code,
        reason = code,
        "yt-dlp download failed"
    );
    Err(DownloadFailure::Failed(DownloaderError::YtDlp { code }))
}

/// Download one file with its talk cut out.
///
/// `None` when SponsorBlock could not be used at all, and an ordinary download
/// should run instead.
pub(crate) async fn without_talk(
    downloader: &YtDlpDownloader,
    url: &str,
    download_dir: &Path,
    progress: &dyn DownloadProgressSink,
    cancel: &CancellationToken,
) -> Result<Option<PathBuf>, DownloadFailure> {
    let staging = Staging::create().await.map_err(DownloadFailure::Failed)?;
    let print_to = staging.path().join("printed.txt");
    let argv = mix_args::download_without_talk(
        url,
        &staging.path().join("%(title)s.%(ext)s"),
        &print_to,
        &downloader.ffmpeg,
    )
    .map_err(DownloadFailure::Failed)?;

    let Some(line) = pull(downloader, url, argv, &print_to, progress, cancel).await? else {
        return Ok(None);
    };
    let from = staged(&staging, &line).ok_or_else(|| {
        DownloadFailure::Failed(DownloaderError::InstallFailed {
            message: UNRESOLVED_PATH.to_owned(),
        })
    })?;
    let to = download_dir.join(from.file_name().unwrap_or_default());

    match publish(&[(from, to.clone())], cancel).await {
        Ok(true) => Ok(Some(to)),
        Ok(false) => Err(DownloadFailure::Cancelled),
        Err(error) => Err(DownloadFailure::Failed(error)),
    }
}

/// The file yt-dlp says it wrote, by its name inside the work folder.
///
/// Only the name is used, so a printed path can never point anywhere else.
pub(crate) fn staged(staging: &Staging, printed: &str) -> Option<PathBuf> {
    let path = staging.path().join(Path::new(printed).file_name()?);
    path.is_file().then_some(path)
}
