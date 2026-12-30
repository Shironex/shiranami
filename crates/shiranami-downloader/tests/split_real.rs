//! Splitting against the real yt-dlp and ffmpeg, when the app installed them.
//!
//! Skipped otherwise, like `real_ytdlp.rs`. No network: the "video" is a tone
//! generated here, handed to yt-dlp as already-extracted metadata, and
//! SponsorBlock is a loopback server. Everything after that is the real thing.

#[path = "support/http_server.rs"]
mod http_server;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use http_server::{Reply, TestServer};
use shiranami_core::models::{DownloadChapter, DownloadProgress};
use shiranami_downloader::bin::layout::{self, Platform};
use shiranami_downloader::download::{
    DownloadProgressSink, DownloadRequest, DownloadRunner, YtDlpDownloader,
};
use shiranami_downloader::spawn::{
    FfmpegAvailability, LineSink, ProcessError, ProcessOutput, ProcessRunner, ProcessSpec,
    TokioRunner,
};
use tokio_util::sync::CancellationToken;

/// The folder the app installed both tools in.
fn installed() -> Option<PathBuf> {
    let found = [
        shiranami_core::paths::dirs::data_dir(),
        shiranami_core::paths::dirs::legacy_data_dir(),
    ]
    .into_iter()
    .flatten()
    .map(|data| layout::bin_dir(&data))
    .find(|bin| {
        [
            layout::yt_dlp_path(bin, Platform::HOST),
            layout::ffmpeg_path(bin, Platform::HOST),
            layout::ffprobe_path(bin, Platform::HOST),
        ]
        .iter()
        .all(|tool| tool.is_file())
    });
    if found.is_none() {
        eprintln!("skipping: yt-dlp and ffmpeg are not installed through the app");
    }
    found
}

/// Runs the real tools, but points yt-dlp at local files instead of a site.
struct Offline {
    info: PathBuf,
    sponsorblock: String,
}

#[async_trait::async_trait]
impl ProcessRunner for Offline {
    async fn run(
        &self,
        mut spec: ProcessSpec,
        lines: Option<&(dyn LineSink + '_)>,
        cancel: &CancellationToken,
    ) -> Result<ProcessOutput, ProcessError> {
        if spec
            .args
            .first()
            .is_some_and(|arg| arg == "--ignore-config")
        {
            spec.args.truncate(spec.args.len() - 2);
            spec.args.extend([
                "--enable-file-urls".to_owned(),
                "--sponsorblock-api".to_owned(),
                self.sponsorblock.clone(),
                "--load-info-json".to_owned(),
                self.info.to_string_lossy().into_owned(),
            ]);
        }
        TokioRunner::new().run(spec, lines, cancel).await
    }
}

struct Quiet;

impl DownloadProgressSink for Quiet {
    fn progress(&self, _event: DownloadProgress) {}
}

struct Scene {
    temp: tempfile::TempDir,
    bin: PathBuf,
    seconds: u32,
}

impl Scene {
    async fn new(bin: PathBuf, seconds: u32) -> Self {
        let scene = Self {
            temp: tempfile::tempdir().expect("a temporary directory"),
            bin,
            seconds,
        };
        scene
            .ffmpeg(&[
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency=330:duration={seconds}"),
                "-c:a",
                "libopus",
                "-b:a",
                "24k",
                &scene.at("mix.webm"),
            ])
            .await;
        scene
            .ffmpeg(&[
                "-f",
                "lavfi",
                "-i",
                "color=c=purple:s=320x180",
                "-frames:v",
                "1",
                &scene.at("cover.png"),
            ])
            .await;
        std::fs::create_dir(scene.temp.path().join("downloads")).expect("create");
        scene
    }

    fn at(&self, name: &str) -> String {
        self.temp.path().join(name).to_string_lossy().into_owned()
    }

    async fn ffmpeg(&self, args: &[&str]) {
        let spec = ProcessSpec::capturing(
            layout::ffmpeg_path(&self.bin, Platform::HOST),
            args.iter().map(|arg| (*arg).to_owned()).collect(),
        );
        let output = TokioRunner::new()
            .run(spec, None, &CancellationToken::new())
            .await
            .expect("ffmpeg runs");
        assert_eq!(output.code, 0, "{}", output.stderr);
    }

    fn runner(&self, sponsorblock: String) -> YtDlpDownloader {
        let info = self.temp.path().join("info.json");
        let file = |name: &str| format!("file://{}", self.at(name).replace('\\', "/"));
        std::fs::write(
            &info,
            serde_json::json!({
                "id": "abcdefghijk", "title": "My Mix", "_type": "video",
                "extractor": "youtube", "extractor_key": "Youtube",
                "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk",
                "duration": self.seconds, "uploader": "Some Channel", "upload_date": "20240102",
                "formats": [{"format_id": "251", "url": file("mix.webm"), "ext": "webm",
                             "vcodec": "none", "acodec": "opus"}],
                "thumbnails": [{"url": file("cover.png")}],
                "chapters": [
                    {"start_time": 0, "end_time": 20, "title": "One"},
                    {"start_time": 20, "end_time": self.seconds, "title": "Two"},
                ],
            })
            .to_string(),
        )
        .expect("write the metadata");

        YtDlpDownloader::new(
            Arc::new(Offline { info, sponsorblock }),
            layout::yt_dlp_path(&self.bin, Platform::HOST),
            FfmpegAvailability::Managed(self.bin.clone()),
            Vec::new(),
        )
    }

    fn request(&self, cut_talk: bool) -> DownloadRequest {
        DownloadRequest {
            url: "https://www.youtube.com/watch?v=abcdefghijk".to_owned(),
            download_dir: self.temp.path().join("downloads"),
            title: "My Mix".to_owned(),
            youtube_id: Some("abcdefghijk".to_owned()),
            cut_talk,
        }
    }
}

fn chapter(index: u32, title: &str, start: u32, end: u32) -> DownloadChapter {
    DownloadChapter {
        index,
        title: title.to_owned(),
        start_ms: start * 1_000,
        end_ms: end * 1_000,
        file_path: None,
    }
}

fn segments() -> Reply {
    let part = |from: u32, to: u32, category: &str| {
        serde_json::json!({
            "segment": [from, to], "category": category, "actionType": "skip",
            "videoDuration": 60, "UUID": format!("{from}"), "description": "",
            "locked": 0, "votes": 1,
        })
    };
    Reply::Body(
        serde_json::json!([{ "videoID": "abcdefghijk", "segments": [
            part(5, 10, "music_offtopic"), part(50, 60, "outro"),
        ]}])
        .to_string()
        .into_bytes(),
    )
}

#[track_caller]
fn assert_lasts(path: &Path, seconds: f64) {
    let metadata = shiranami_metadata::read_metadata(path, None).expect("a readable song");
    let duration = metadata.duration;
    assert!(
        (duration - seconds).abs() < 0.15,
        "{} lasts {duration}, not {seconds}",
        path.display()
    );
}

fn path_of(song: &DownloadChapter) -> &Path {
    Path::new(song.file_path.as_deref().expect("a path"))
}

#[tokio::test]
async fn a_hundred_chapters_come_out_whole_and_tagged() {
    let Some(bin) = installed() else { return };
    let scene = Scene::new(bin, 200).await;
    let mut chapters: Vec<_> = (0..100)
        .map(|at| chapter(at + 1, "Nujabes - -i \"x\" = \\ 夜", at * 2, at * 2 + 2))
        .collect();
    chapters.push(chapter(101, "past the end", 900, 960));

    // Port 9 answers nothing: with the switch off nothing may ask.
    let songs = scene
        .runner("http://127.0.0.1:9".to_owned())
        .download_chapters(
            &scene.request(false),
            &chapters,
            &Quiet,
            &CancellationToken::new(),
        )
        .await
        .expect("split");

    assert_eq!(songs.len(), 100, "a chapter past the end gives no song");
    for song in &songs {
        assert_lasts(path_of(song), 2.0);
    }
    let last = shiranami_metadata::read_metadata(path_of(&songs[99]), Some(scene.temp.path()))
        .expect("readable");
    assert_eq!(last.title, "-i \"x\" = \\ 夜");
    assert_eq!(last.artist, "Nujabes");
    assert_eq!(last.album, "My Mix");
    assert_eq!(last.track_number, Some(100));
    assert!(last.album_art.is_some(), "each song has the cover");
}

#[tokio::test]
async fn talk_is_cut_from_songs_and_from_a_single_file() {
    let Some(bin) = installed() else { return };
    let scene = Scene::new(bin, 60).await;
    let service = TestServer::start(vec![segments(), segments()]).await;
    let runner = scene.runner(service.url(""));
    let cancel = CancellationToken::new();

    let songs = runner
        .download_chapters(
            &scene.request(true),
            &[
                chapter(1, "One", 0, 20),
                chapter(2, "Two", 20, 50),
                chapter(3, "Bye", 50, 60),
            ],
            &Quiet,
            &cancel,
        )
        .await
        .expect("split");
    assert_eq!(songs.len(), 2, "the last chapter was all outro");
    assert_lasts(path_of(&songs[0]), 15.0);
    assert_lasts(path_of(&songs[1]), 30.0);

    let single = runner
        .download(&scene.request(true), &Quiet, &cancel)
        .await
        .expect("downloaded");
    assert_eq!(single.file_name().expect("a name"), "My Mix.mp3");
    assert_lasts(&single, 45.0);

    // Only the start of the id's hash leaves the machine, never the id.
    for path in service.paths() {
        let sent = path
            .strip_prefix("/api/skipSegments/")
            .and_then(|rest| rest.split('?').next())
            .expect("the hash endpoint");
        assert_eq!(sent.len(), 4);
        assert!(!path.contains("abcdefghijk"));
    }
}

#[tokio::test]
async fn a_broken_service_still_gives_every_song() {
    let Some(bin) = installed() else { return };
    let scene = Scene::new(bin, 60).await;
    for reply in [|| Reply::Failing(500), || Reply::Body(b"<html>".to_vec())] {
        let service = TestServer::start((0..8).map(|_| reply()).collect()).await;
        let songs = scene
            .runner(service.url(""))
            .download_chapters(
                &scene.request(true),
                &[chapter(1, "One", 0, 20), chapter(2, "Two", 20, 60)],
                &Quiet,
                &CancellationToken::new(),
            )
            .await
            .expect("split");
        assert_eq!(songs.len(), 2);
        assert_lasts(path_of(&songs[0]), 20.0);
        assert!(!service.paths().is_empty(), "it was asked");
    }
}
