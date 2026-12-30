//! Splitting by chapters, over tools that do exactly what a test says.
//!
//! What the real yt-dlp and ffmpeg make of the same commands is
//! `split_real.rs`; this is the part that has to hold on a machine with neither:
//! which files exist afterwards, on success and on every way out.

#[path = "support/tools.rs"]
mod support;

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use shiranami_core::models::{DownloadChapter, DownloadProgressStatus};
use shiranami_downloader::download::{DownloadFailure, DownloadRunner};
use support::{Bench, Service, Tools};
use tokio_util::sync::CancellationToken;

fn chapters(titles: &[&str]) -> Vec<DownloadChapter> {
    (0..)
        .zip(titles)
        .map(|(at, title)| DownloadChapter {
            index: at + 1,
            title: (*title).to_owned(),
            start_ms: at * 20_000,
            end_ms: (at + 1) * 20_000,
            file_path: None,
        })
        .collect()
}

fn code(failure: &DownloadFailure) -> String {
    failure.to_string()
}

#[tokio::test]
async fn only_the_chosen_songs_are_written_and_nothing_else() {
    let bench = Bench::new(Tools::default());
    let mut chosen = chapters(&["Nujabes - Feather", "Skip me", "Rain", "Rain"]);
    chosen.remove(1);

    let songs = bench
        .split("My Mix", &chosen, false, &CancellationToken::new())
        .await
        .expect("split");

    assert_eq!(
        bench.files(),
        [
            "My Mix [dQw4w9WgXcQ]/01 Nujabes - Feather.mp3",
            "My Mix [dQw4w9WgXcQ]/03 Rain.mp3",
            "My Mix [dQw4w9WgXcQ]/04 Rain.mp3",
        ]
    );
    assert_eq!(songs.len(), 3);
    for song in &songs {
        assert!(Path::new(song.file_path.as_deref().expect("a path")).is_file());
    }
    let cuts = bench.tools.cuts();
    let first = cuts
        .iter()
        .find(|argv| argv.contains(&"title=Feather".to_owned()))
        .expect("the first song");
    for tag in [
        "artist=Nujabes",
        "album=My Mix",
        "album_artist=Some Channel",
        "track=1",
        "date=2024",
    ] {
        assert!(first.contains(&tag.to_owned()), "{tag}");
    }

    let work = Path::new(first.last().expect("an output")).parent();
    assert!(!work.expect("a folder").exists(), "the work folder is gone");
}

#[tokio::test]
async fn a_hundred_hostile_chapters_stay_in_one_folder() {
    let odd = [
        "../../../etc/passwd",
        "--exec=calc.exe",
        "",
        "Intro",
        "Intro",
        "C:\\Windows\\x",
        "a/b\\c:d*e?f\"g<h>i|j",
        "\u{202e}gpj.exe",
        "...",
        "-",
    ];
    let long = "夜".repeat(400);
    let titles: Vec<&str> = (0..100)
        .map(|at| {
            if at == 50 {
                long.as_str()
            } else {
                odd[at % odd.len()]
            }
        })
        .collect();
    let bench = Bench::new(Tools::default());

    let songs = bench
        .split(
            "../--evil/..",
            &chapters(&titles),
            false,
            &CancellationToken::new(),
        )
        .await
        .expect("split");

    let files = bench.files();
    assert_eq!((songs.len(), files.len()), (100, 100));
    assert!(
        files.iter().all(|file| file.matches('/').count() == 1),
        "{files:?}"
    );
    let distinct: BTreeSet<_> = files.iter().map(|file| file.to_lowercase()).collect();
    assert_eq!(distinct.len(), 100);

    let progress: Vec<f64> = bench
        .events
        .0
        .lock()
        .expect("not poisoned")
        .iter()
        .filter(|event| event.status == DownloadProgressStatus::Converting)
        .map(|event| event.progress)
        .collect();
    assert_eq!(progress.first(), Some(&0.0));
    assert!(progress.len() >= 100);
}

#[tokio::test]
async fn a_failed_cut_leaves_the_downloads_folder_untouched() {
    let bench = Bench::new(Tools {
        failing_cut: Some(4),
        ..Tools::default()
    });
    let failure = bench
        .split(
            "Mix",
            &chapters(&["a"; 10]),
            false,
            &CancellationToken::new(),
        )
        .await
        .expect_err("a cut failed");

    assert_eq!(code(&failure), "yt_dlp_split_failed");
    assert!(bench.is_untouched());
    let work = bench.tools.cuts()[0].last().cloned().expect("an output");
    assert!(!Path::new(&work).parent().expect("a folder").exists());
}

#[tokio::test]
async fn cancelling_while_cutting_leaves_the_downloads_folder_untouched() {
    let cancel = CancellationToken::new();
    let bench = Bench::new(Tools {
        cancel_at: Some((4, cancel.clone())),
        ..Tools::default()
    });
    let failure = bench
        .split("Mix", &chapters(&["a"; 10]), false, &cancel)
        .await
        .expect_err("cancelled");

    assert!(matches!(failure, DownloadFailure::Cancelled));
    assert!(bench.is_untouched());
}

/// The slots for cutting are shared, so another mix can hold all of them.
#[tokio::test]
async fn cancelling_does_not_wait_for_a_free_slot() {
    let busy = Bench::new(Tools {
        endless: true,
        ..Tools::default()
    });
    let waiting = Bench::new(Tools::default());
    let (stop_busy, stop_waiting) = (CancellationToken::new(), CancellationToken::new());
    let chapters = chapters(&["a", "b", "c"]);

    let holds_every_slot = busy.split("Mix", &chapters, false, &stop_busy);
    let has_to_wait = async {
        while busy.tools.cuts().len() < 3 {
            tokio::task::yield_now().await;
        }
        let cancelled = async {
            while waiting.tools.runs().is_empty() {
                tokio::task::yield_now().await;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert!(waiting.tools.cuts().is_empty(), "it has no slot");
            stop_waiting.cancel();
        };
        let split = waiting.split("Mix", &chapters, false, &stop_waiting);
        let ended = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(split, cancelled).0
        })
        .await;
        stop_busy.cancel();
        ended
    };

    let (_, ended) = tokio::join!(holds_every_slot, has_to_wait);
    let failure = ended.expect("at once").expect_err("cancelled");
    assert!(matches!(failure, DownloadFailure::Cancelled));
}

#[tokio::test]
async fn a_chapter_without_audio_is_left_out_and_the_rest_are_saved() {
    let bench = Bench::new(Tools {
        silent: BTreeSet::from([2]),
        ..Tools::default()
    });
    let songs = bench
        .split(
            "Mix",
            &chapters(&["a", "b", "c"]),
            false,
            &CancellationToken::new(),
        )
        .await
        .expect("split");

    let indexes: Vec<u32> = songs.iter().map(|song| song.index).collect();
    assert_eq!(indexes, [1, 3]);
    assert_eq!(bench.files().len(), 2);
}

#[tokio::test]
async fn without_ffmpeg_nothing_is_downloaded_and_the_reason_is_named() {
    let bench = Bench::new(Tools::default());
    let ffprobe = format!("ffprobe{}", std::env::consts::EXE_SUFFIX);
    std::fs::remove_file(bench.temp.path().join(ffprobe)).expect("remove");

    let failure = bench
        .split(
            "Mix",
            &chapters(&["a", "b"]),
            true,
            &CancellationToken::new(),
        )
        .await
        .expect_err("no ffmpeg");

    assert_eq!(code(&failure), "yt_dlp_split_needs_ffmpeg");
    assert!(bench.tools.runs().is_empty());

    // One file, the choice that is left, asks for nothing ffmpeg has to do.
    bench
        .runner()
        .download(
            &bench.request("Mix", true),
            &bench.events,
            &CancellationToken::new(),
        )
        .await
        .expect("downloaded");
    let runs = bench.tools.runs();
    assert_eq!(runs.len(), 1);
    for needs_it in ["-x", "--add-metadata", "--ffmpeg-location"] {
        assert!(!runs[0].contains(&needs_it.to_owned()), "{needs_it}");
    }
}

#[tokio::test]
async fn splitting_the_same_video_again_adds_no_second_copy() {
    let bench = Bench::new(Tools::default());
    let chapters = chapters(&["a", "b"]);
    for _ in 0..2 {
        bench
            .split("Mix", &chapters, false, &CancellationToken::new())
            .await
            .expect("split");
    }
    assert_eq!(bench.files().len(), 2);
}

fn asked(runs: &[Vec<String>]) -> usize {
    runs.iter()
        .filter(|argv| argv.iter().any(|arg| arg.starts_with("--sponsorblock-")))
        .count()
}

#[tokio::test]
async fn sponsorblock_is_only_ever_named_when_the_switch_is_on() {
    for on in [false, true] {
        let bench = Bench::new(Tools::default());
        let cancel = CancellationToken::new();
        bench
            .split("Mix", &chapters(&["a", "b"]), on, &cancel)
            .await
            .expect("split");
        bench
            .runner()
            .download(&bench.request("Mix", on), &bench.events, &cancel)
            .await
            .expect("downloaded");
        assert_eq!(asked(&bench.tools.runs()), if on { 2 } else { 0 });
    }
}

#[tokio::test]
async fn talk_is_cut_out_of_the_song_it_falls_in_and_moves_no_other() {
    let bench = Bench::new(Tools::default());
    bench
        .split(
            "Mix",
            &chapters(&["a", "b"]),
            true,
            &CancellationToken::new(),
        )
        .await
        .expect("split");

    let cuts = bench.tools.cuts();
    let times = |title: &str| {
        let argv = cuts
            .iter()
            .find(|argv| argv.contains(&format!("title={title}")))
            .expect("the song");
        argv.windows(4)
            .filter(|window| window[0] == "-ss")
            .map(|window| (window[1].clone(), window[3].clone()))
            .collect::<Vec<_>>()
    };
    let pair = |start: &str, length: &str| (start.to_owned(), length.to_owned());
    assert_eq!(
        times("a"),
        [pair("0.000", "5.000"), pair("10.000", "10.000")]
    );
    assert_eq!(times("b"), [pair("20.000", "20.000")]);
}

#[tokio::test]
async fn an_unwell_service_never_costs_the_download() {
    for service in [Service::Unreachable, Service::Nonsense] {
        let bench = Bench::new(Tools {
            service,
            ..Tools::default()
        });
        let cancel = CancellationToken::new();
        let songs = bench
            .split("Mix", &chapters(&["a", "b"]), true, &cancel)
            .await
            .expect("split anyway");
        assert_eq!(songs.len(), 2);

        let path = bench
            .runner()
            .download(&bench.request("Mix", true), &bench.events, &cancel)
            .await
            .expect("downloaded anyway");
        assert!(path.is_file() && path.starts_with(bench.downloads()));
    }
}

/// One slow or broken answer is enough: the downloads after it do not ask.
#[tokio::test]
async fn a_service_that_failed_once_is_left_alone() {
    for service in [Service::Unreachable, Service::Nonsense] {
        let bench = Bench::new(Tools {
            service,
            ..Tools::default()
        });
        let cancel = CancellationToken::new();
        let runner = bench.runner();
        let request = bench.request("Mix", true);
        for _ in 0..3 {
            runner
                .download_chapters(&request, &chapters(&["a", "b"]), &bench.events, &cancel)
                .await
                .expect("split");
            runner
                .download(&request, &bench.events, &cancel)
                .await
                .expect("downloaded");
        }
        assert_eq!(asked(&bench.tools.runs()), 1);
    }
}

/// A failure after SponsorBlock answered is not its fault, and trying again
/// without it would download a whole mix a second time.
#[tokio::test]
async fn a_later_failure_is_not_blamed_on_the_service() {
    let bench = Bench::new(Tools {
        service: Service::AnswersThenRefused,
        ..Tools::default()
    });
    let cancel = CancellationToken::new();
    let runner = bench.runner();
    let request = bench.request("Mix", true);
    for asked_before in 0..2 {
        assert_eq!(asked(&bench.tools.runs()), asked_before * 2, "still asked");
        runner
            .download_chapters(&request, &chapters(&["a", "b"]), &bench.events, &cancel)
            .await
            .expect_err("refused");
        runner
            .download(&request, &bench.events, &cancel)
            .await
            .expect_err("refused");
    }
    assert_eq!(bench.tools.runs().len(), 4, "one run each, none repeated");
}
