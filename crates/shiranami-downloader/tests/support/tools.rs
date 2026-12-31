//! Pretend yt-dlp and ffmpeg for the split tests, and a downloads folder.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use shiranami_core::models::{DownloadChapter, DownloadProgress};
use shiranami_downloader::download::{
    DownloadFailure, DownloadProgressSink, DownloadRequest, DownloadRunner, YtDlpDownloader,
};
use shiranami_downloader::spawn::{
    FfmpegAvailability, LineSink, ProcessError, ProcessOutput, ProcessRunner, ProcessSpec,
};
use tokio_util::sync::CancellationToken;

const URL: &str = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/// How SponsorBlock behaves when yt-dlp asks it.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Service {
    /// Answers with one part, 5 s to 10 s.
    Answers,
    /// Cannot be reached: the download works, the exit status is 1.
    Unreachable,
    /// Answers nonsense: yt-dlp dies before it downloads.
    Nonsense,
    /// Answers, and then the site refuses the download itself.
    AnswersThenRefused,
}

/// Pretends to be both tools.
pub(crate) struct Tools {
    pub(crate) service: Service,
    /// The cut that fails, counted from 1.
    pub(crate) failing_cut: Option<usize>,
    /// Cancelled during this cut, counted from 1.
    pub(crate) cancel_at: Option<(usize, CancellationToken)>,
    /// Every cut goes on until it is cancelled.
    pub(crate) endless: bool,
    /// Songs with these numbers come out empty.
    pub(crate) silent: BTreeSet<u32>,
    pub(crate) runs: Mutex<Vec<Vec<String>>>,
}

impl Default for Tools {
    fn default() -> Self {
        Self {
            service: Service::Answers,
            failing_cut: None,
            cancel_at: None,
            endless: false,
            silent: BTreeSet::new(),
            runs: Mutex::default(),
        }
    }
}

impl Tools {
    pub(crate) fn runs(&self) -> Vec<Vec<String>> {
        self.runs.lock().expect("not poisoned").clone()
    }

    pub(crate) fn cuts(&self) -> Vec<Vec<String>> {
        let mut runs = self.runs();
        runs.retain(|argv| argv.last().is_some_and(|last| last.ends_with(".mp3")));
        runs
    }

    fn yt_dlp(&self, argv: &[String]) -> ProcessOutput {
        let after = |flag: &str| {
            let at = argv.iter().position(|arg| arg == flag)?;
            argv.get(at + 1).cloned()
        };
        let asks = argv.iter().any(|arg| arg.starts_with("--sponsorblock-"));
        let asking = "[SponsorBlock] Fetching SponsorBlock segments\n";
        let died = |stdout: String, stderr: &str| ProcessOutput {
            stdout,
            stderr: stderr.to_owned(),
            code: 1,
            truncated: false,
        };
        if asks && self.service == Service::Nonsense {
            return died(asking.to_owned(), "Traceback: JSONDecodeError");
        }
        if asks && self.service == Service::AnswersThenRefused {
            return died(
                format!("{asking}[info] dQw4w9WgXcQ: Downloading 1 format(s): 251\n"),
                "ERROR: unable to download video data: HTTP Error 403: Forbidden",
            );
        }

        let at = argv
            .iter()
            .position(|arg| arg == "--print-to-file")
            .expect("prints where it wrote");
        let print_to = &argv[at + 2];
        let template = after("-o").expect("an output template");
        let written = template
            .replace("%(title)s", "A Mix")
            .replace("%(ext)s", if asks { "mp3" } else { "webm" });
        std::fs::write(&written, vec![0; 4_096]).expect("write the audio");

        let printed = if argv[at + 1].contains("sponsorblock_chapters") {
            let mut info = serde_json::json!({
                "filepath": written, "uploader": "Some Channel", "upload_date": "20240102",
            });
            if asks && self.service == Service::Answers {
                info["sponsorblock_chapters"] =
                    serde_json::json!([{"start_time": 5, "end_time": 10.0, "category": "sponsor"}]);
            }
            info.to_string()
        } else {
            written
        };
        std::fs::write(print_to, format!("{printed}\n")).expect("print");

        if asks && self.service == Service::Unreachable {
            return died(
                format!("{asking}[download] Destination: x.webm\n"),
                "ERROR: Preprocessing: Unable to communicate with SponsorBlock API: timed out",
            );
        }
        ProcessOutput::default()
    }
}

#[async_trait::async_trait]
impl ProcessRunner for Tools {
    async fn run(
        &self,
        spec: ProcessSpec,
        _lines: Option<&(dyn LineSink + '_)>,
        cancel: &CancellationToken,
    ) -> Result<ProcessOutput, ProcessError> {
        if cancel.is_cancelled() {
            return Err(ProcessError::Cancelled);
        }
        self.runs
            .lock()
            .expect("not poisoned")
            .push(spec.args.clone());
        if spec.program.ends_with("yt-dlp") {
            return Ok(self.yt_dlp(&spec.args));
        }

        if self.endless {
            cancel.cancelled().await;
            return Err(ProcessError::Cancelled);
        }

        let output = spec.args.last().expect("an output");
        let nth = self.cuts().len();
        if let Some((at, token)) = &self.cancel_at
            && nth >= *at
        {
            std::fs::write(output, "half a song").expect("write");
            token.cancel();
            return Err(ProcessError::Cancelled);
        }
        if self.failing_cut.is_some_and(|at| nth >= at) {
            std::fs::write(output, "half a song").expect("write");
            return Ok(ProcessOutput {
                stderr: "No space left on device".to_owned(),
                code: 1,
                ..ProcessOutput::default()
            });
        }
        let silent = self
            .silent
            .iter()
            .any(|index| output.ends_with(&format!("song-{index}.mp3")));
        std::fs::write(output, vec![0; if silent { 100 } else { 4_096 }]).expect("write");
        Ok(ProcessOutput::default())
    }
}

#[derive(Default)]
pub(crate) struct Events(pub(crate) Mutex<Vec<DownloadProgress>>);

impl DownloadProgressSink for Events {
    fn progress(&self, event: DownloadProgress) {
        self.0.lock().expect("not poisoned").push(event);
    }
}

/// A downloads folder, and an installed (empty) ffmpeg pair.
pub(crate) struct Bench {
    pub(crate) temp: tempfile::TempDir,
    pub(crate) tools: Arc<Tools>,
    pub(crate) events: Events,
}

impl Bench {
    pub(crate) fn new(tools: Tools) -> Self {
        let temp = tempfile::tempdir().expect("a temporary directory");
        let suffix = std::env::consts::EXE_SUFFIX;
        for tool in ["ffmpeg", "ffprobe"] {
            std::fs::write(temp.path().join(format!("{tool}{suffix}")), "").expect("write");
        }
        std::fs::create_dir(temp.path().join("downloads")).expect("create");
        Self {
            temp,
            tools: Arc::new(tools),
            events: Events::default(),
        }
    }

    pub(crate) fn downloads(&self) -> PathBuf {
        self.temp.path().join("downloads")
    }

    pub(crate) fn runner(&self) -> YtDlpDownloader {
        YtDlpDownloader::new(
            Arc::clone(&self.tools) as Arc<dyn ProcessRunner>,
            PathBuf::from("yt-dlp"),
            FfmpegAvailability::Managed(self.temp.path().to_path_buf()),
            Vec::new(),
        )
    }

    pub(crate) fn request(&self, title: &str, cut_talk: bool) -> DownloadRequest {
        DownloadRequest {
            url: URL.to_owned(),
            download_dir: self.downloads(),
            title: title.to_owned(),
            youtube_id: Some("dQw4w9WgXcQ".to_owned()),
            cut_talk,
        }
    }

    pub(crate) async fn split(
        &self,
        title: &str,
        chapters: &[DownloadChapter],
        cut_talk: bool,
        cancel: &CancellationToken,
    ) -> Result<Vec<DownloadChapter>, DownloadFailure> {
        self.runner()
            .download_chapters(
                &self.request(title, cut_talk),
                chapters,
                &self.events,
                cancel,
            )
            .await
    }

    /// Every file under the downloads folder, relative to it.
    pub(crate) fn files(&self) -> Vec<String> {
        fn walk(root: &Path, at: &Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(at).expect("readable").flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(root, &path, found);
                } else {
                    let inside = path.strip_prefix(root).expect("inside");
                    found.push(inside.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        let mut found = Vec::new();
        walk(&self.downloads(), &self.downloads(), &mut found);
        found.sort();
        found
    }

    pub(crate) fn is_untouched(&self) -> bool {
        std::fs::read_dir(self.downloads())
            .expect("readable")
            .next()
            .is_none()
    }
}
